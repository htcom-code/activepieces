import { isNil } from '@activepieces/shared';
import { useQuery } from '@tanstack/react-query';
import { t } from 'i18next';
import { CircleAlert, CircleCheck, RefreshCw } from 'lucide-react';
import { useState } from 'react';

import { TextWithTooltip } from '@/components/custom/text-with-tooltip';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { aiProviderApi, aiProviderKeys } from '@/features/platform-admin';
import { api } from '@/lib/api';

export function ServerModelPickerDialog({
  configId,
  open,
  onOpenChange,
  addedModelIds,
  onAdd,
}: {
  configId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  addedModelIds: string[];
  onAdd: (modelIds: string[]) => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const {
    data: serverModels = [],
    error,
    isError,
    isFetching,
    isSuccess,
    refetch,
  } = useQuery({
    queryKey: [...aiProviderKeys.configModels(configId), 'suggested'],
    queryFn: () => aiProviderApi.listSuggestedModelsForConfig(configId),
    enabled: open,
    retry: false,
    staleTime: 0,
  });

  const term = search.trim().toLowerCase();
  const serverModelIds = serverModels.map((model) => model.id);
  const shutdownDates = new Map(
    serverModels.flatMap((model) =>
      isNil(model.shutdownDate) ? [] : [[model.id, model.shutdownDate]],
    ),
  );
  const shownIds = serverModelIds.filter((modelId) =>
    modelId.toLowerCase().includes(term),
  );
  const pickableShownIds = shownIds.filter(
    (modelId) => !addedModelIds.includes(modelId),
  );
  const allShownPicked =
    pickableShownIds.length > 0 &&
    pickableShownIds.every((modelId) => picked.includes(modelId));

  const close = () => {
    setPicked([]);
    setSearch('');
    onOpenChange(false);
  };
  const togglePicked = (modelId: string) =>
    setPicked(
      picked.includes(modelId)
        ? picked.filter((current) => current !== modelId)
        : [...picked, modelId],
    );
  const toggleAllShown = () =>
    setPicked(
      allShownPicked
        ? picked.filter((modelId) => !pickableShownIds.includes(modelId))
        : [
            ...picked,
            ...pickableShownIds.filter((modelId) => !picked.includes(modelId)),
          ],
    );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('Models on the server')}</DialogTitle>
          <DialogDescription>
            {t(
              "Activepieces asks this key's server for its model list, which also tests the connection.",
            )}
          </DialogDescription>
        </DialogHeader>

        {isFetching && (
          <p className="py-6 text-center text-sm text-gray-11">
            {t('Connecting to the server…')}
          </p>
        )}

        {!isFetching && isError && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('Connection failed')}</AlertTitle>
            <AlertDescription className="break-words">
              {api.extractServerErrorMessage(
                error,
                t('Could not list the models of this server.'),
              )}
            </AlertDescription>
          </Alert>
        )}

        {!isFetching && isSuccess && (
          <div className="flex flex-col gap-3">
            <p className="flex items-center gap-2 text-sm text-gray-12">
              <CircleCheck className="size-4 shrink-0 text-success-11" />
              {t('serverChatModelsCount', { count: serverModelIds.length })}
            </p>
            {serverModelIds.length === 0 ? (
              <p className="text-sm text-gray-11">
                {t(
                  'There is nothing to pick from. Add the model ids by hand instead.',
                )}
              </p>
            ) : (
              <>
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t('Search models')}
                />
                <div className="flex flex-col rounded-md border border-gray-6">
                  <label className="flex items-center gap-3 border-b border-gray-6 px-3 py-2 text-sm text-gray-11">
                    <Checkbox
                      checked={allShownPicked}
                      disabled={pickableShownIds.length === 0}
                      onCheckedChange={toggleAllShown}
                      aria-label={t('Select all')}
                    />
                    {t('Select all')}
                  </label>
                  <ScrollArea className="max-h-72">
                    {shownIds.map((modelId) => {
                      const added = addedModelIds.includes(modelId);
                      return (
                        <label
                          key={modelId}
                          className="flex items-center gap-3 border-b border-gray-6 px-3 py-2 last:border-b-0"
                        >
                          <Checkbox
                            checked={added || picked.includes(modelId)}
                            disabled={added}
                            onCheckedChange={() => togglePicked(modelId)}
                          />
                          <div className="min-w-0 flex-1">
                            <TextWithTooltip tooltipMessage={modelId}>
                              <p className="truncate font-mono text-sm">
                                {modelId}
                              </p>
                            </TextWithTooltip>
                          </div>
                          {shutdownDates.has(modelId) && (
                            <span className="shrink-0 text-xs text-warning-11">
                              {t('Shuts down {date}', {
                                date: shutdownDates.get(modelId),
                              })}
                            </span>
                          )}
                          {added && (
                            <Badge variant="outline" className="shrink-0">
                              {t('Added')}
                            </Badge>
                          )}
                        </label>
                      );
                    })}
                    {shownIds.length === 0 && (
                      <p className="px-3 py-4 text-sm text-gray-11">
                        {t('No models match your search.')}
                      </p>
                    )}
                  </ScrollArea>
                </div>
              </>
            )}
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isFetching}
            onClick={() => refetch()}
          >
            <RefreshCw className="size-4" />
            {t('Test again')}
          </Button>
          <Button
            type="button"
            disabled={picked.length === 0}
            onClick={() => {
              onAdd(picked);
              close();
            }}
          >
            {t('addPickedModelsCount', { count: picked.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
