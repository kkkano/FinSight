import { useLayoutEffect, useRef, useState } from 'react';
import { assertAttachmentCount, readPngAttachment, PngAttachmentError, type PngAttachment } from '../utils/pngAttachments';

/** 附件只在输入框内存中存在，晚到的读取结果不能穿越账号/会话。 */
export function usePngAttachments(sessionId: string, ownerId?: string | null) {
  const scope = JSON.stringify([ownerId || null, sessionId]);
  const generation = useRef(0);
  const [draft, setDraft] = useState<{ scope: string; items: PngAttachment[] }>({ scope, items: [] });
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const attachments = draft.scope === scope ? draft.items : [];

  useLayoutEffect(() => {
    setDraft({ scope, items: [] });
    setReading(false);
    setError('');
    setErrorCode('');
    return () => { generation.current += 1; };
  }, [scope]);

  const replace = (items: PngAttachment[]) => {
    generation.current += 1;
    setDraft({ scope, items });
    setReading(false);
    setError('');
    setErrorCode('');
  };
  const clear = () => replace([]);
  const remove = (id: string) => replace(attachments.filter((item) => item.id !== id));
  const add = async (files: File[]) => {
    if (!files.length || reading) return;
    const version = ++generation.current;
    setError('');
    setErrorCode('');
    try {
      assertAttachmentCount(attachments.length, files.length);
      setReading(true);
      const added = await Promise.all(files.map(readPngAttachment));
      if (generation.current !== version) return;
      setDraft({ scope, items: [...attachments, ...added] });
    } catch (failure) {
      if (generation.current === version) {
        setErrorCode(failure instanceof PngAttachmentError ? failure.code : 'png_read');
        setError(failure instanceof Error ? failure.message : '图片读取失败，请重试。');
      }
    } finally {
      if (generation.current === version) setReading(false);
    }
  };
  return { attachments, reading, error, errorCode, add, remove, clear };
}

