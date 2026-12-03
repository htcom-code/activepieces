import { ActivepiecesError, AIProviderModelType, isNil, OpenAICompatibleProviderConfig } from '@activepieces/shared'
import { AxiosError, AxiosHeaders } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockRequest, mockIsSsrfFilterError } = vi.hoisted(() => ({ mockRequest: vi.fn(), mockIsSsrfFilterError: vi.fn() }))

vi.mock('@activepieces/server-utils', () => ({
    safeHttp: { axios: { request: mockRequest }, isSsrfFilterError: mockIsSsrfFilterError },
}))

import { ModelTestResult, SuggestedModel } from '../../../../../src/app/ai/providers/ai-provider'
import { litellmProvider, openAICompatibleProvider } from '../../../../../src/app/ai/providers/openai-compatible-gateway-provider'

const config = (overrides: Partial<OpenAICompatibleProviderConfig> = {}): OpenAICompatibleProviderConfig => ({
    apiKeyHeader: 'Authorization',
    baseUrl: 'https://llm.example.com/v1/',
    models: [{ modelId: 'typed-by-hand', modelName: 'typed-by-hand', modelType: AIProviderModelType.TEXT }],
    ...overrides,
})

const respondWith = (ids: string[]): void => {
    mockRequest.mockResolvedValue({ data: { data: ids.map((id) => ({ id })) } })
}

function suggest(overrides: Partial<OpenAICompatibleProviderConfig> = {}): Promise<SuggestedModel[]> {
    const { suggestModels } = openAICompatibleProvider
    if (isNil(suggestModels)) {
        throw new Error('the OpenAI-compatible provider should suggest models')
    }
    return suggestModels({ apiKey: 'Bearer sk-test' }, config(overrides))
}

describe('openAICompatibleProvider.suggestModels', () => {
    beforeEach(() => {
        mockRequest.mockReset()
        mockIsSsrfFilterError.mockReset()
        mockIsSsrfFilterError.mockReturnValue(false)
    })

    it('asks the server for its models with the same headers chat calls send', async () => {
        respondWith(['llama-4'])

        await suggest({ apiKeyHeader: 'x-api-key', defaultHeaders: { 'x-team': 'ops' } })

        const request = mockRequest.mock.calls[0][0]
        expect(request.url).toBe('https://llm.example.com/v1/models')
        expect(request.headers).toEqual({ 'x-team': 'ops', 'x-api-key': 'Bearer sk-test' })
    })

    it('caps how long and how much the models request may read', async () => {
        respondWith(['llama-4'])

        await suggest()

        const request = mockRequest.mock.calls[0][0]
        expect(request.signal).toBeInstanceOf(AbortSignal)
        expect(request.maxContentLength).toBe(5 * 1024 * 1024)
    })

    it('trims a long run of trailing slashes without stalling', async () => {
        respondWith(['llama-4'])
        const startedAt = performance.now()

        await suggest({ baseUrl: `https://llm.example.com/v1${'/'.repeat(100_000)}x` })

        expect(performance.now() - startedAt).toBeLessThan(1_000)
    })

    it('keeps chat models and drops embeddings, speech and moderation ids', async () => {
        respondWith(['llama-4', 'text-embedding-3-small', 'whisper-1', 'omni-moderation-latest', 'qwen3-32b'])

        await expect(suggest()).resolves.toEqual([{ id: 'llama-4' }, { id: 'qwen3-32b' }])
    })

    it.each([
        { status: 401, reason: 'rejected the API key' },
        { status: 403, reason: 'rejected the API key' },
        { status: 404, reason: 'has no model list at https://llm.example.com/v1/models' },
        { status: 500, reason: 'answered HTTP 500' },
    ])('explains an HTTP $status instead of returning nothing', async ({ status, reason }) => {
        mockRequest.mockRejectedValue(httpError(status))

        await expect(suggest()).rejects.toSatisfy(validationErrorContaining(reason))
    })

    it('explains a request blocked as a private address', async () => {
        mockRequest.mockRejectedValue(new Error('blocked'))
        mockIsSsrfFilterError.mockReturnValue(true)

        await expect(suggest()).rejects.toSatisfy(validationErrorContaining('AP_SSRF_ALLOW_LIST'))
    })

    it('explains a server that cannot be reached', async () => {
        mockRequest.mockRejectedValue(new Error('connect ECONNREFUSED'))

        await expect(suggest()).rejects.toSatisfy(validationErrorContaining('Could not reach https://llm.example.com/v1/: connect ECONNREFUSED'))
    })

    it('explains an answer that is not an OpenAI model list', async () => {
        mockRequest.mockResolvedValue({ data: '<html>login</html>' })

        await expect(suggest()).rejects.toSatisfy(validationErrorContaining('did not answer with an OpenAI model list'))
    })

    it('passes on the shutdown date a server announces', async () => {
        mockRequest.mockResolvedValue({ data: { data: [{ id: 'gpt-5', shutdown_date: '2026-12-11' }, { id: 'gpt-6.1', shutdown_date: null }] } })

        await expect(suggest()).resolves.toEqual([{ id: 'gpt-5', shutdownDate: '2026-12-11' }, { id: 'gpt-6.1' }])
    })

    it('returns an empty list when the server lists no chat models', async () => {
        respondWith(['text-embedding-3-small'])

        await expect(suggest()).resolves.toEqual([])
    })

    it('does not change the models the key actually offers', async () => {
        respondWith(['llama-4'])

        await expect(openAICompatibleProvider.listModels({ apiKey: 'k' }, config())).resolves.toEqual([
            { id: 'typed-by-hand', name: 'typed-by-hand', type: AIProviderModelType.TEXT },
        ])
        expect(mockRequest).not.toHaveBeenCalled()
    })
})

describe('litellmProvider.suggestModels', () => {
    beforeEach(() => {
        mockRequest.mockReset()
        mockIsSsrfFilterError.mockReturnValue(false)
    })

    it.each([
        { apiKey: 'sk-test', apiKeyHeader: 'Authorization', expected: { authorization: 'Bearer sk-test' } },
        { apiKey: 'Bearer sk-test', apiKeyHeader: 'Authorization', expected: { authorization: 'Bearer sk-test' } },
        { apiKey: 'sk-test', apiKeyHeader: '', expected: { authorization: 'Bearer sk-test' } },
        { apiKey: 'sk-test', apiKeyHeader: 'x-litellm-api-key', expected: { 'x-litellm-api-key': 'sk-test' } },
    ])('sends the key the way generation does for header "$apiKeyHeader" and key "$apiKey"', async ({ apiKey, apiKeyHeader, expected }) => {
        respondWith(['prod-smart'])
        const { suggestModels } = litellmProvider
        if (isNil(suggestModels)) {
            throw new Error('the LiteLLM provider should suggest models')
        }

        await expect(suggestModels({ apiKey }, config({ apiKeyHeader }))).resolves.toEqual([{ id: 'prod-smart' }])

        const headers: Record<string, string> = mockRequest.mock.calls[0][0].headers
        expect(Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))).toEqual(expected)
    })
})

function httpError(status: number, data: unknown = {}): AxiosError {
    return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_RESPONSE', undefined, undefined, {
        status,
        statusText: '',
        headers: {},
        config: { headers: new AxiosHeaders() },
        data,
    })
}

function validationErrorContaining(text: string): (error: unknown) => boolean {
    return (error: unknown) => error instanceof ActivepiecesError && JSON.stringify(error.error.params).includes(text)
}

describe('openAICompatibleProvider.checkConnection', () => {
    beforeEach(() => {
        mockRequest.mockReset()
        mockIsSsrfFilterError.mockReturnValue(false)
    })

    it('passes when the model list answers', async () => {
        respondWith(['llama-4'])

        await expect(checkConnection()).resolves.toBeUndefined()
        expect(mockRequest.mock.calls[0][0].url).toBe('https://llm.example.com/v1/models')
    })

    it('throws the raw HTTP error so the key status is classified from it', async () => {
        const error = httpError(401)
        mockRequest.mockRejectedValue(error)

        await expect(checkConnection()).rejects.toBe(error)
    })
})

describe('openAICompatibleProvider.testModel', () => {
    beforeEach(() => {
        mockRequest.mockReset()
        mockIsSsrfFilterError.mockReturnValue(false)
    })

    it('sends one short chat completion the way generation does', async () => {
        mockRequest.mockResolvedValue({ data: { choices: [{ message: { content: ' ok ' } }] } })

        const result = await testModel({ modelId: 'llama-4' })

        const request = mockRequest.mock.calls[0][0]
        expect(request.method).toBe('POST')
        expect(request.url).toBe('https://llm.example.com/v1/chat/completions')
        expect(request.data).toMatchObject({ model: 'llama-4', max_tokens: 16 })
        expect(request.headers).toMatchObject({ Authorization: 'Bearer sk-test' })
        expect(result).toMatchObject({ ok: true, reply: 'ok' })
    })

    it('uses the Responses API with its 16-token minimum when the key is set to it', async () => {
        mockRequest.mockResolvedValue({ data: { output: [{ content: [{ text: 'ok' }] }] } })

        const result = await testModel({ modelId: 'gpt-6.1', overrides: { apiStyle: 'responses' } })

        const request = mockRequest.mock.calls[0][0]
        expect(request.url).toBe('https://llm.example.com/v1/responses')
        expect(request.data).toMatchObject({ model: 'gpt-6.1', max_output_tokens: 16, store: false })
        expect(result).toMatchObject({ ok: true, reply: 'ok' })
    })

    it('reports a model the server refuses as a failed result with its message', async () => {
        mockRequest.mockRejectedValue(httpError(404, { error: { message: 'model not found: llama-9' } }))

        await expect(testModel({ modelId: 'llama-9' })).resolves.toMatchObject({
            ok: false,
            statusCode: 404,
            message: 'HTTP 404: model not found: llama-9',
        })
    })

    it('reports an unreachable server as a failed result', async () => {
        mockRequest.mockRejectedValue(new Error('connect ECONNREFUSED'))

        await expect(testModel({ modelId: 'llama-4' })).resolves.toMatchObject({
            ok: false,
            message: 'Could not reach https://llm.example.com/v1/: connect ECONNREFUSED',
        })
    })
})

function checkConnection(): Promise<void> {
    const { checkConnection: check } = openAICompatibleProvider
    if (isNil(check)) {
        throw new Error('the OpenAI-compatible provider should check its connection')
    }
    return check({ apiKey: 'Bearer sk-test' }, config())
}

function testModel({ modelId, overrides = {} }: { modelId: string, overrides?: Partial<OpenAICompatibleProviderConfig> }): Promise<ModelTestResult> {
    const { testModel: test } = openAICompatibleProvider
    if (isNil(test)) {
        throw new Error('the OpenAI-compatible provider should test a model')
    }
    return test({ apiKey: 'Bearer sk-test' }, config(overrides), modelId)
}
