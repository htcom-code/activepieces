import { AIProviderAuthConfig, AIProviderConfig, AIProviderModel } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'

export const MODEL_LIST_TIMEOUT_MS = 15_000

export type AIProviderStrategy<T extends AIProviderAuthConfig, C extends AIProviderConfig> = {
    name: string
    modelIdsAreCustomerNamed?: boolean
    validationSkipsModelEndpoint?: boolean
    listModels(authConfig: T, config: C): Promise<AIProviderModel[]>
    suggestModels?(authConfig: T, config: C): Promise<SuggestedModel[]>
    checkConnection?(authConfig: T, config: C): Promise<void>
    testModel?(authConfig: T, config: C, modelId: string): Promise<ModelTestResult>
    validateConnection(authConfig: T, config: C, log: FastifyBaseLogger): Promise<void>
    syncModels?(params: { authConfig: T, config: C, mode: ModelSyncMode }): Promise<C>
}

export type ModelSyncMode = 'save' | 'refresh'

export type SuggestedModel = {
    id: string
    shutdownDate?: string
}

export type ModelTestResult = {
    ok: boolean
    latencyMs: number
    reply?: string
    statusCode?: number
    message?: string
}
