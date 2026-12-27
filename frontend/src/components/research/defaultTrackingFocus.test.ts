import { describe, expect, it } from 'vitest';

import { defaultTrackingFocus } from '../../utils/researchLinks';

describe('defaultTrackingFocus', () => {
  it('优先从回答正文提取可验证的下次判断并清理格式标记', () => {
    const answer = [
      '不能完全抵消，服务仅填补产品缺口的 42.0%。[5]',
      '**下次验证判断：**看下一季度 `iPad` 增长能否延续、**iPhone** 是否转正。[5]',
    ].join('\n');
    expect(defaultTrackingFocus(answer, '苹果服务收入能否抵消硬件下滑？')).toBe(
      '看下一季度 iPad 增长能否延续、iPhone 是否转正。',
    );
  });

  it('回答不含下次验证段落时回退到原问题前 180 字', () => {
    const longQuestion = '苹'.repeat(210);
    expect(defaultTrackingFocus('只是一段普通说明，没有下一步验证。', longQuestion)).toBe('苹'.repeat(180));
    expect(defaultTrackingFocus(undefined, '  英伟达毛利率指引兑现了吗？  ')).toBe('英伟达毛利率指引兑现了吗？');
  });
});
