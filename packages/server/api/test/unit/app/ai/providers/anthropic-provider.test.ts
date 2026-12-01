import { HttpError } from '@activepieces/pieces-common'
import { ActivepiecesError, ErrorCode } from '@activepieces/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSendRequest } = vi.hoisted(() => ({ mockSendRequest: vi.fn() }))

vi.mock('@activepieces/pieces-common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@activepieces/pieces-common')>()
    return { ...actual, httpClient: { sendRequest: mockSendRequest } }
})

import { anthropicProvider } from '../../../../../src/app/ai/providers/anthropic-provider'

describe('anthropicProvider', () => {
    beforeEach(() => {
        mockSendRequest.mockReset()
        mockSendRequest.mockResolvedValue({ body: { data: [{ id: 'claude-x', display_name: 'Claude X' }] } })
    })

    it('sends the workspace id header when one is set', async () => {
        await anthropicProvider.listModels({ apiKey: 'k' }, { workspaceId: ' wrkspc_1 ' })

        const request = mockSendRequest.mock.calls[0][0]
        expect(request.headers['anthropic-workspace-id']).toBe('wrkspc_1')
        expect(request.headers['x-api-key']).toBe('k')
    })

    it.each([{}, { workspaceId: '' }])('leaves the workspace header out without a workspace id (%o)', async (config) => {
        await anthropicProvider.listModels({ apiKey: 'k' }, config)

        const request = mockSendRequest.mock.calls[0][0]
        expect(request.headers).not.toHaveProperty('anthropic-workspace-id')
    })

    it('explains a missing workspace id instead of a generic failure', async () => {
        mockSendRequest.mockRejectedValue(workspaceRejection())

        const error = await anthropicProvider.validateConnection({ apiKey: 'k' }, {}, log).catch((e: unknown) => e)

        expect(error).toBeInstanceOf(ActivepiecesError)
        expect(error).toMatchObject({ error: { code: ErrorCode.VALIDATION } })
        expect(String(JSON.stringify(error))).toContain('workspace ID')
    })

    it('passes other failures through unchanged', async () => {
        const rejection = new HttpError({}, { status: 401, responseBody: { error: { type: 'authentication_error' } } })
        mockSendRequest.mockRejectedValue(rejection)

        await expect(anthropicProvider.validateConnection({ apiKey: 'bad' }, {}, log)).rejects.toBe(rejection)
    })
})

function workspaceRejection(): HttpError {
    return new HttpError({}, {
        status: 400,
        responseBody: { type: 'error', error: { type: 'invalid_request_error', message: 'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header.' } },
    })
}

const log = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never
