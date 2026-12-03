import { isNil } from '@activepieces/shared';
import { useMutation } from '@tanstack/react-query';
import { t } from 'i18next';
import { CircleAlert, CircleCheck, Play } from 'lucide-react';

import { TextWithTooltip } from '@/components/custom/text-with-tooltip';
import { Button } from '@/components/ui/button';
import { aiProviderApi, ModelTestResult } from '@/features/platform-admin';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

export function ModelTestButton({
  configId,
  modelId,
}: {
  configId: string;
  modelId: string;
}) {
  const {
    mutate: runTest,
    data: result,
    error,
    isPending,
  } = useMutation({
    mutationFn: () => aiProviderApi.testModelForConfig({ configId, modelId }),
    onError: () => undefined,
  });

  const outcome = isPending ? undefined : testOutcome({ result, error });

  return (
    <>
      {outcome && (
        <div className="flex min-w-0 max-w-xs items-center gap-1.5">
          {outcome.ok ? (
            <CircleCheck className="size-3.5 shrink-0 text-success-11" />
          ) : (
            <CircleAlert className="size-3.5 shrink-0 text-danger-11" />
          )}
          <TextWithTooltip tooltipMessage={outcome.text}>
            <p
              className={cn(
                'truncate text-xs',
                outcome.ok ? 'text-gray-11' : 'text-danger-11',
              )}
            >
              {outcome.text}
            </p>
          </TextWithTooltip>
        </div>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        loading={isPending}
        onClick={() => runTest()}
      >
        <Play className="size-3.5" />
        {t('Test')}
      </Button>
    </>
  );
}

function testOutcome({
  result,
  error,
}: {
  result: ModelTestResult | undefined;
  error: Error | null;
}): { ok: boolean; text: string } | undefined {
  if (!isNil(error)) {
    return {
      ok: false,
      text: api.extractServerErrorMessage(
        error,
        t('Could not run the model test.'),
      ),
    };
  }
  if (isNil(result)) {
    return undefined;
  }
  if (!result.ok) {
    return {
      ok: false,
      text: result.message ?? t('The model did not answer.'),
    };
  }
  return {
    ok: true,
    text: t('Answered in {seconds}s: {reply}', {
      seconds: (result.latencyMs / 1000).toFixed(1),
      reply: result.reply ?? '',
    }),
  };
}
