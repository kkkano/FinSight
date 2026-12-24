export function resolveModelIconUrl(
  iconUrl?: string | null,
  model?: string | null,
  provider?: string | null,
): string | null {
  if (iconUrl && iconUrl.trim()) return iconUrl.trim();
  const key = `${model || ''} ${provider || ''}`.trim().toLowerCase();
  if (!key) return null;
  if (/\bstep-|\bstepfun\b/.test(key)) return '/model-icons/stepfun.png';
  if (/\bgpt-|\bchatgpt|\bo[134]\b|\bo[134]-|\bopenai\b/.test(key)) return '/model-icons/openai.svg';
  if (/\bclaude|\banthropic\b/.test(key)) return '/model-icons/anthropic.svg';
  if (/\bgemini|\bgoogle\b/.test(key)) return '/model-icons/gemini.svg';
  if (/\bqwen|\bdashscope|\balibaba/.test(key)) return '/model-icons/qwen.svg';
  if (/\bdeepseek/.test(key)) return '/model-icons/deepseek.svg';
  if (/\bgrok|\bx\.ai\b|\bxai\b/.test(key)) return '/model-icons/xai.svg';
  return null;
}
