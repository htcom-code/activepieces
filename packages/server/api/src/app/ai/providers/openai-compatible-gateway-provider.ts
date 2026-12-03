import { litellmAuth } from '@activepieces/ai-providers'
import { safeHttp } from '@activepieces/server-utils'
import { ActivepiecesError, AIProviderModel, aiProviderUtils, ErrorCode, isNil, OpenAICompatibleProviderAuthConfig, OpenAICompatibleProviderConfig, spreadIfDefined, tryCatch, tryCatchSync } from '@activepieces/shared'
import { isAxiosError } from 'axios'
import { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { AIProviderStrategy, MODEL_LIST_TIMEOUT_MS } from './ai-provider'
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

async function listServerModelIds({ baseUrl, headers }: { baseUrl: string, headers: Record<string, string> }): Promise<string[]> {
    const url = `${baseUrl.replace(/\/$/, '')}/models`
    const { data: response, error } = await tryCatch(() => safeHttp.axios.request<unknown>({
        method: 'GET',
        url,
        timeout: MODEL_LIST_TIMEOUT_MS,
        signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS),
        maxContentLength: MAX_MODELS_RESPONSE_BYTES,
        headers,
    }))
    if (!isNil(error)) {
        throw modelListError({ error, url, baseUrl })
    }
    const parsed = ModelIdsResponse.safeParse(response?.data)
    if (!parsed.success) {
        throw validationError(`${url} did not answer with an OpenAI model list. Check that the base URL points at the API, usually ending in /v1.`)
    }
    return parsed.data.data
        .map((model) => model.id)
        .filter((modelId) => aiProviderUtils.isChatModelId({ modelId }))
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

function validationError(message: string): ActivepiecesError {
    return new ActivepiecesError({ code: ErrorCode.VALIDATION, params: { message } })
}

const HTTP_PROTOCOLS = ['http:', 'https:']

const MAX_MODELS_RESPONSE_BYTES = 5 * 1024 * 1024

const ModelIdsResponse = z.object({ data: z.array(z.object({ id: z.string() })) })

export const openAICompatibleProvider: AIProviderStrategy<OpenAICompatibleProviderAuthConfig, OpenAICompatibleProviderConfig> = {
    name: 'OpenAI Compatible',
    validationSkipsModelEndpoint: true,
    async validateConnection(authConfig: OpenAICompatibleProviderAuthConfig, providerConfig: OpenAICompatibleProviderConfig, _log: FastifyBaseLogger): Promise<void> {
        assertUsableBaseUrl({ baseUrl: providerConfig.baseUrl })
        assertUsableHeader({ name: providerConfig.apiKeyHeader, value: authConfig.apiKey, field: 'The API key header' })
        for (const [name, value] of Object.entries(providerConfig.defaultHeaders ?? {})) {
            assertUsableHeader({ name, value, field: `The extra header "${name}"` })
        }
    },
    async listModels(_authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig): Promise<AIProviderModel[]> {
        return config.models.map(m => ({
            id: m.modelId,
            name: m.modelName,
            type: m.modelType,
        }))
    },
    async suggestModels(authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig): Promise<string[]> {
        return listServerModelIds({
            baseUrl: config.baseUrl,
            headers: { ...(config.defaultHeaders ?? {}), [config.apiKeyHeader]: authConfig.apiKey },
        })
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
    async suggestModels(authConfig: OpenAICompatibleProviderAuthConfig, config: OpenAICompatibleProviderConfig): Promise<string[]> {
        return listServerModelIds({
            baseUrl: config.baseUrl,
            headers: litellmAuth.buildHeaders({ apiKeyHeader: config.apiKeyHeader, apiKey: authConfig.apiKey, defaultHeaders: config.defaultHeaders }),
        })
    },
}
