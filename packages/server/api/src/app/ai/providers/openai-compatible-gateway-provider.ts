import { litellmAuth } from '@activepieces/ai-providers'
import { safeHttp } from '@activepieces/server-utils'
import { ActivepiecesError, AIProviderModel, aiProviderUtils, ErrorCode, isNil, OpenAICompatibleProviderAuthConfig, OpenAICompatibleProviderConfig, spreadIfDefined, tryCatch, tryCatchSync } from '@activepieces/shared'
import { AxiosResponse, isAxiosError } from 'axios'
import { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { AIProviderStrategy, MODEL_LIST_TIMEOUT_MS, ModelTestResult, SuggestedModel } from './ai-provider'
import { litellmDiscovery } from './litellm-discovery'

function assertUsableBaseUrl({ baseUrl }: { baseUrl: string }): void {
    const { data: parsed } = tryCatchSync(() => new URL(baseUrl))
    if (!isNil(parsed) && HTTP_PROTOCOLS.includes(parsed.protocol)) {
        return
    }
    throw new ActivepiecesError({
        code: ErrorCode.VALIDATION,
        params: { message: `"${baseUrl}" is not a valid base URL. Enter the full address of the API over http or https, for example https://api.example.com/v1` },
    })
}

function assertUsableHeader({ name, value, field }: { name: string, value: string, field: string }): void {
    const { error } = tryCatchSync(() => new Headers({ [name]: value }))
    if (isNil(error)) {
        return
    }
    throw new ActivepiecesError({
        code: ErrorCode.VALIDATION,
        params: { message: `${field} cannot be sent as written. Enter the header name on its own, for example Authorization, put its value in the API key field, and keep line breaks out of both` },
    })
}

async function listServerModels({ baseUrl, headers }: { baseUrl: string, headers: Record<string, string> }): Promise<SuggestedModel[]> {
    const url = modelsUrl({ baseUrl })
    const { data: response, error } = await tryCatch(() => requestModelList({ url, headers }))
    if (!isNil(error)) {
        throw modelListError({ error, url, baseUrl })
    }
    const parsed = ModelListResponse.safeParse(response?.data)
    if (!parsed.success) {
        throw validationError(`${url} did not answer with an OpenAI model list. Check that the base URL points at the API, usually ending in /v1.`)
    }
    return parsed.data.data
        .filter((model) => aiProviderUtils.isChatModelId({ modelId: model.id }))
        .map((model) => ({ id: model.id, ...spreadIfDefined('shutdownDate', model.shutdown_date ?? undefined) }))
}

async function checkServerConnection({ baseUrl, headers }: { baseUrl: string, headers: Record<string, string> }): Promise<void> {
    await requestModelList({ url: modelsUrl({ baseUrl }), headers })
}

async function testServerModel({ baseUrl, headers, modelId, apiStyle }: {
    baseUrl: string
    headers: Record<string, string>
    modelId: string
    apiStyle: 'chat' | 'responses'
}): Promise<ModelTestResult> {
    const root = baseUrl.replace(/\/$/, '')
    const request = apiStyle === 'responses'
        ? { url: `${root}/responses`, data: { model: modelId, input: TEST_PROMPT, max_output_tokens: TEST_MAX_OUTPUT_TOKENS, store: false } }
        : { url: `${root}/chat/completions`, data: { model: modelId, messages: [{ role: 'user', content: TEST_PROMPT }], max_tokens: TEST_MAX_OUTPUT_TOKENS } }
    const startedAt = Date.now()
    const { data: response, error } = await tryCatch(() => safeHttp.axios.request<unknown>({
        method: 'POST',
        url: request.url,
        data: request.data,
        headers: { ...headers, 'Content-Type': 'application/json' },
        timeout: MODEL_TEST_TIMEOUT_MS,
        signal: AbortSignal.timeout(MODEL_TEST_TIMEOUT_MS),
        maxContentLength: MAX_MODELS_RESPONSE_BYTES,
    }))
    const latencyMs = Date.now() - startedAt
    if (!isNil(error)) {
        return { ok: false, latencyMs, ...modelTestFailure({ error, baseUrl }) }
    }
    return { ok: true, latencyMs, reply: replyText({ body: response?.data, apiStyle }) }
}

function modelTestFailure({ error, baseUrl }: { error: unknown, baseUrl: string }): { statusCode?: number, message: string } {
    if (safeHttp.isSsrfFilterError(error)) {
        return { message: `Activepieces blocked the request to ${baseUrl} because it points to a private or internal address. Add that IP or CIDR range to AP_SSRF_ALLOW_LIST.` }
    }
    if (!isAxiosError(error) || isNil(error.response)) {
        const detail = error instanceof Error ? error.message : String(error)
        return { message: `Could not reach ${baseUrl}: ${detail}` }
    }
    const statusCode = error.response.status
    return { statusCode, message: `HTTP ${statusCode}: ${serverErrorDetail({ body: error.response.data })}` }
}

function serverErrorDetail({ body }: { body: unknown }): string {
    const parsed = ServerErrorBody.safeParse(body)
    if (parsed.success) {
        return typeof parsed.data.error === 'string' ? parsed.data.error : parsed.data.error.message
    }
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    return (text ?? '').slice(0, MAX_ERROR_DETAIL_LENGTH)
}

function replyText({ body, apiStyle }: { body: unknown, apiStyle: 'chat' | 'responses' }): string {
    if (apiStyle === 'responses') {
        const parsed = ResponsesBody.safeParse(body)
        const texts = parsed.success
            ? parsed.data.output.flatMap((item) => item.content ?? []).flatMap((part) => isNil(part.text) ? [] : [part.text])
            : []
        return texts.join('').trim().slice(0, MAX_REPLY_LENGTH)
    }
    const parsed = ChatBody.safeParse(body)
    return parsed.success ? (parsed.data.choices[0]?.message?.content ?? '').trim().slice(0, MAX_REPLY_LENGTH) : ''
}

function requestModelList({ url, headers }: { url: string, headers: Record<string, string> }): Promise<AxiosResponse<unknown>> {
    return safeHttp.axios.request<unknown>({
        method: 'GET',
        url,
        timeout: MODEL_LIST_TIMEOUT_MS,
        signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS),
        maxContentLength: MAX_MODELS_RESPONSE_BYTES,
        headers,
    })
}

function modelsUrl({ baseUrl }: { baseUrl: string }): string {
    return `${baseUrl.replace(/\/$/, '')}/models`
}

function modelListError({ error, url, baseUrl }: { error: unknown, url: string, baseUrl: string }): ActivepiecesError {
    if (safeHttp.isSsrfFilterError(error)) {
        return validationError(`Activepieces blocked the request to ${baseUrl} because it points to a private or internal address. Add that IP or CIDR range to AP_SSRF_ALLOW_LIST.`)
    }
    const statusCode = isAxiosError(error) ? error.response?.status : undefined
    if (statusCode === 401 || statusCode === 403) {
        return validationError(`The server rejected the API key (HTTP ${statusCode}). Check the key and the API key header.`)
    }
    if (statusCode === 404) {
        return validationError(`The server has no model list at ${url} (HTTP 404). Check the base URL, or add models by hand.`)
    }
    if (!isNil(statusCode)) {
        return validationError(`The server answered HTTP ${statusCode} for ${url}.`)
    }
    const detail = error instanceof Error ? error.message : String(error)
    return validationError(`Could not reach ${baseUrl}: ${detail}. Check the base URL and that the server is running.`)
}

function customHeaders({ authConfig, config }: { authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig }): Record<string, string> {
    return { ...(config.defaultHeaders ?? {}), [config.apiKeyHeader]: authConfig.apiKey }
}

function litellmHeaders({ authConfig, config }: { authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig }): Record<string, string> {
    return litellmAuth.buildHeaders({ apiKeyHeader: config.apiKeyHeader, apiKey: authConfig.apiKey, defaultHeaders: config.defaultHeaders })
}

function assertUsableConfig({ authConfig, config }: { authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig }): void {
    assertUsableBaseUrl({ baseUrl: config.baseUrl })
    assertUsableHeader({ name: config.apiKeyHeader, value: authConfig.apiKey, field: 'The API key header' })
    for (const [name, value] of Object.entries(config.defaultHeaders ?? {})) {
        assertUsableHeader({ name, value, field: `The extra header "${name}"` })
    }
}

function validationError(message: string): ActivepiecesError {
    return new ActivepiecesError({ code: ErrorCode.VALIDATION, params: { message } })
}

const HTTP_PROTOCOLS = ['http:', 'https:']

const MAX_MODELS_RESPONSE_BYTES = 5 * 1024 * 1024

const MODEL_TEST_TIMEOUT_MS = 60_000

const TEST_PROMPT = 'Reply with the single word: ok'

const TEST_MAX_OUTPUT_TOKENS = 16

const MAX_REPLY_LENGTH = 200

const MAX_ERROR_DETAIL_LENGTH = 500

const ModelListResponse = z.object({
    data: z.array(z.object({ id: z.string(), shutdown_date: z.string().nullish() })),
})

const ServerErrorBody = z.object({ error: z.union([z.string(), z.object({ message: z.string() })]) })

const ChatBody = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().nullish() }).nullish() })) })

const ResponsesBody = z.object({
    output: z.array(z.object({ content: z.array(z.object({ text: z.string().nullish() })).nullish() })),
})

export const openAICompatibleProvider: AIProviderStrategy<OpenAICompatibleProviderAuthConfig, OpenAICompatibleProviderConfig> = {
    name: 'OpenAI Compatible',
    validationSkipsModelEndpoint: true,
    async validateConnection(authConfig: OpenAICompatibleProviderAuthConfig, providerConfig: OpenAICompatibleProviderConfig, _log: FastifyBaseLogger): Promise<void> {
        assertUsableConfig({ authConfig, config: providerConfig })
    },
    async checkConnection(authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig): Promise<void> {
        assertUsableConfig({ authConfig, config })
        await checkServerConnection({ baseUrl: config.baseUrl, headers: customHeaders({ authConfig, config }) })
    },
    async testModel(authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig, modelId: string): Promise<ModelTestResult> {
        assertUsableConfig({ authConfig, config })
        return testServerModel({ baseUrl: config.baseUrl, headers: customHeaders({ authConfig, config }), modelId, apiStyle: config.apiStyle ?? 'chat' })
    },
    async listModels(_authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig): Promise<AIProviderModel[]> {
        return config.models.map(m => ({
            id: m.modelId,
            name: m.modelName,
            type: m.modelType,
        }))
    },
    async suggestModels(authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig): Promise<SuggestedModel[]> {
        return listServerModels({ baseUrl: config.baseUrl, headers: customHeaders({ authConfig, config }) })
    },
}

export const litellmProvider: AIProviderStrategy<OpenAICompatibleProviderAuthConfig, OpenAICompatibleProviderConfig> = {
    ...openAICompatibleProvider,
    name: 'LiteLLM',
    syncModels: litellmDiscovery.syncModels,
    async listModels(_authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig): Promise<AIProviderModel[]> {
        return config.models.map(m => ({
            id: m.modelId,
            name: m.modelName,
            type: m.modelType,
            ...spreadIfDefined('metadata', m.metadata),
        }))
    },
    async suggestModels(authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig): Promise<SuggestedModel[]> {
        return listServerModels({ baseUrl: config.baseUrl, headers: litellmHeaders({ authConfig, config }) })
    },
    async checkConnection(authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig): Promise<void> {
        assertUsableConfig({ authConfig, config })
        await checkServerConnection({ baseUrl: config.baseUrl, headers: litellmHeaders({ authConfig, config }) })
    },
    async testModel(authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig, modelId: string): Promise<ModelTestResult> {
        assertUsableConfig({ authConfig, config })
        return testServerModel({ baseUrl: config.baseUrl, headers: litellmHeaders({ authConfig, config }), modelId, apiStyle: 'chat' })
    },
}
