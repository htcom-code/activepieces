import { httpClient, HttpError, HttpMethod } from '@activepieces/pieces-common'
import { ActivepiecesError, AIProviderModel, AIProviderModelType, AnthropicProviderAuthConfig, AnthropicProviderConfig, ErrorCode, isNil, tryCatch } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { AIProviderStrategy } from './ai-provider'

export const anthropicProvider: AIProviderStrategy<AnthropicProviderAuthConfig, AnthropicProviderConfig> = {
    name: 'Anthropic',
    async validateConnection(authConfig: AnthropicProviderAuthConfig, config: AnthropicProviderConfig, _log: FastifyBaseLogger): Promise<void> {
        await anthropicProvider.listModels(authConfig, config)
    },
    async listModels(authConfig: AnthropicProviderAuthConfig, config: AnthropicProviderConfig): Promise<AIProviderModel[]> {
        const { data: res, error } = await tryCatch(() => httpClient.sendRequest<{ data: AnthropicModel[] }>({
            url: 'https://api.anthropic.com/v1/models?limit=1000',
            method: HttpMethod.GET,
            headers: {
                'x-api-key': authConfig.apiKey,
                'Content-Type': 'application/json',
                'anthropic-version': '2023-06-01',
                ...workspaceHeaders({ workspaceId: config.workspaceId }),
            },
        }))
        if (error !== null) {
            throw workspaceProblem({ error, workspaceId: config.workspaceId }) ?? error
        }

        const { data } = res.body

        return data.map((model: AnthropicModel) => ({
            id: model.id,
            name: model.display_name,
            type: AIProviderModelType.TEXT,
        }))
    },
}

function workspaceHeaders({ workspaceId }: { workspaceId: string | undefined }): Record<string, string> {
    if (isNil(workspaceId) || workspaceId.trim().length === 0) {
        return {}
    }
    return { [WORKSPACE_HEADER]: workspaceId.trim() }
}

function workspaceProblem({ error, workspaceId }: { error: unknown, workspaceId: string | undefined }): ActivepiecesError | undefined {
    if (!(error instanceof HttpError) || !JSON.stringify(error.response.body ?? '').includes(WORKSPACE_HEADER)) {
        return undefined
    }
    const message = isNil(workspaceId)
        ? 'This Anthropic API key is not scoped to a workspace. Enter the workspace ID, or use an API key that is scoped to a workspace.'
        : 'Anthropic rejected the workspace ID. Check that it belongs to the organization of this API key.'
    return new ActivepiecesError({ code: ErrorCode.VALIDATION, params: { message } })
}

const WORKSPACE_HEADER = 'anthropic-workspace-id'

type AnthropicModel = {
    id: string
    display_name: string
}
