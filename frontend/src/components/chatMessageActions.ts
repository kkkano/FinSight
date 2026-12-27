type ChatLoadingState = { isChatLoading: boolean };

export const MESSAGE_ACTION_LABELS = {
  retry: '重新研究',
  export: '导出回答',
  delete: '删除回答',
} as const;

export function canRetryMessage(getState: () => ChatLoadingState): boolean {
  return !getState().isChatLoading;
}

export async function copyTextWithFeedback(
  content: string,
  writeText: (text: string) => Promise<void>,
  onCopied: () => void,
  onFailure: (error: unknown) => void,
): Promise<boolean> {
  try {
    await writeText(content);
    onCopied();
    return true;
  } catch (error) {
    onFailure(error);
    return false;
  }
}
