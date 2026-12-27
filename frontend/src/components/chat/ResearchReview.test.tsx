import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatList } from '../ChatList';
import { ToastProvider } from '../ui/Toast';
import { ResearchReviewBlock } from './ResearchReview';
import { useChatStream } from '../../hooks/useChatStream';
import { useStore } from '../../store/useStore';
import { useDashboardStore } from '../../store/dashboardStore';
import type { Message } from '../../types';
import type { ResearchReview } from '../../types/runtime';
import * as http from '../../api/http';

vi.mock('react', async (importOriginal) => ({ ...await importOriginal<typeof import('react')>(),
  useCallback: (callback: unknown) => callback }));
vi.mock('../ui', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../../store/useStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/useStore')>();
  return { ...actual, useStore: Object.assign((selector?: (state: ReturnType<typeof actual.useStore.getState>) => unknown) =>
    selector ? selector(actual.useStore.getState()) : actual.useStore.getState(), actual.useStore) };
});
vi.mock('../charts/EChart', () => ({ default: () => <div /> }));

const answer = 'AAPL 价格为 **10.25 美元**[1]。第二个数为 10.250。';
const review: ResearchReview = { status: 'completed', review_id: 'review-1', verdict: 'revise',
  findings: [{ quote: '**10.25 美元**[1]', issue: '价格与报价不符', evidence: '报价记录为 10.5 美元', suggestion: '更正价格' }],
  coverage: [{ requirement: '走势图', met: false }] };
const original: Message = { id: 'original-answer', runId: 'original-run', role: 'assistant', content: answer, timestamp: 2,
  tickers: ['AAPL'],
  blocks: [{ id: 'answer', kind: 'text', content: answer, revision: 0 }, { id: review.review_id, kind: 'review', review, revision: 1 }],
  evidence_pool: [{ source_id: '1', title: '报价', url: 'https://fixture.invalid/quote' }] };

const reportMessage: Message = {
  ...original,
  requestSnapshot: { query: '请核对价格并画图', outputMode: 'investment_report', history: [] },
};

function renderMessage(message: Message) {
  useStore.setState({ messages: [{ id: 'question', role: 'user', content: '请核对价格并画图', timestamp: 1 }, message] });
  return renderToStaticMarkup(<MemoryRouter><ToastProvider><ChatList /></ToastProvider></MemoryRouter>);
}

function findButton(node: ReactNode): ReactElement<{ onClick: () => Promise<void>; children?: ReactNode }> | undefined {
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  if (node.type === 'button') return node as ReturnType<typeof findButton>;
  return Children.toArray(node.props.children).map(findButton).find(Boolean);
}

describe('只读核查显示与修订请求', () => {
  beforeEach(() => {
    useStore.getState().setAuthIdentity(null);
    useStore.getState().clearConversationContext();
    useStore.setState({ messages: [], isChatLoading: false, chatLoadingBySession: {}, abortControllersBySession: {} });
    useDashboardStore.setState({ activeAsset: null, activeSelections: [] });
  });
  afterEach(() => {
    useStore.getState().clearConversationContext();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('hides review cards and never renders blue mark highlights on ordinary chat messages', () => {
    const markup = renderMessage(original);
    expect(markup).not.toContain('<mark');
    expect(markup).not.toContain('data-review-id');
    expect(markup).not.toContain('按核查意见修订');
    expect(markup).toContain('href="#research-source-1"');
    expect(markup).toContain('/dashboard/AAPL');
    expect(markup).toContain('第二个数为 10.250。');
    expect(useStore.getState().messages.at(-1)?.content).toBe(answer);
    expect(useStore.getState().messages.at(-1)?.blocks).toEqual(original.blocks);
  });

  it('renders a single-line collapsed review disclosure without body marks for formal reports', () => {
    const markup = renderMessage(reportMessage);
    expect(markup).not.toContain('<mark');
    expect(markup).toContain('data-review-id="review-1"');
    expect(markup).toContain('2 项待核对');
    expect(markup).not.toContain('按核查意见修订');
    const details = renderToStaticMarkup(<ResearchReviewBlock review={review} answer={answer} expanded />);
    expect(details).toContain('尚未交付');
    expect(details).toContain(`data-quote-offset="${answer.indexOf(review.findings![0].quote)}"`);
    expect(markup).toContain('href="#research-source-1"');
    expect(markup).toContain('/dashboard/AAPL');
    expect(useStore.getState().messages.at(-1)?.content).toBe(answer);
  });

  it('keeps quote offset -1 for paraphrased findings without adding any body highlights', () => {
    const changed = { ...review, findings: [{ ...review.findings![0], quote: '**10.25美元**[1]' }] };
    const markup = renderMessage({
      ...reportMessage,
      blocks: [original.blocks![0], { id: changed.review_id, kind: 'review', review: changed, revision: 1 }],
    });
    expect(markup).not.toContain('<mark');
    expect(renderToStaticMarkup(<ResearchReviewBlock review={changed} answer={answer} expanded />)).toContain('data-quote-offset="-1"');
    expect(useStore.getState().messages.at(-1)?.content).toBe(answer);
  });

  it.each([
    [{ status: 'running', review_id: 'r' }, '正在核查回答…'],
    [{ status: 'completed', review_id: 'r', verdict: 'pass', findings: [], coverage: [] }, '已核查'],
    [{ status: 'completed', review_id: 'r', verdict: 'insufficient', findings: [], coverage: [] }, '资料不足以核实'],
    [{ status: 'unavailable', review_id: 'r', error_code: 'review_timeout' }, '核查超时，回答已保留。'],
  ] as const)('renders structured review state without replacing the answer', (value, expected) => {
    const markup = renderToStaticMarkup(<ResearchReviewBlock review={value as ResearchReview} answer={answer} />);
    expect(markup).toContain(expected);
    if (value.status === 'unavailable') {
      expect(markup).toContain('<details');
      expect(markup).not.toContain('已核查');
      expect(markup).not.toContain('资料不足以核实');
    }
  });

  it('retains prior report text and review under existing disclosure controls', () => {
    const revised = 'AAPL 价格为 10.5 美元[1]。';
    const nextReview: ResearchReview = { status: 'completed', review_id: 'review-2', supersedes_review_id: review.review_id,
      verdict: 'pass', findings: [], coverage: [] };
    const markup = renderMessage({ ...original, content: revised, blocks: [...original.blocks!,
      { id: 'answer-v2', kind: 'text', content: revised, revision: 1, revision_of: ['answer'], review_id: review.review_id },
      { id: nextReview.review_id, kind: 'review', review: nextReview, revision: 1 }] });
    expect(markup).toContain('修订前的回答');
    expect(markup).toContain('修订版');
    expect(markup).not.toContain('10.25 美元');
    expect(markup).toContain('10.5 美元');
    expect(markup).toContain('已核查');
    expect(markup).not.toContain('按核查意见修订');
    expect(useStore.getState().messages.at(-1)?.blocks?.[0]).toEqual(original.blocks![0]);
  });

  it('links a cloud-restored revision to its original answer without needing a local request snapshot', () => {
    const markup = renderMessage({ ...original, id: 'revised-answer', reviewRevision: {
      source_message_id: 'prior-answer', source_run_id: 'prior-run', review_id: 'prior-review',
      answer: '原答案', findings: [], coverage: [],
    } });
    expect(markup).toContain('href="#message-prior-answer"');
    expect(markup).toContain('查看修订前的回答');
  });

  it('restores the retry button for an interrupted report with a saved answer digest', () => {
    const interrupted: ResearchReview = { status: 'unavailable', review_id: 'interrupted',
      error_code: 'review_timeout', answer_sha256: 'saved' };
    const html = renderMessage({ ...original, blocks: [original.blocks![0],
      { id: 'interrupted', kind: 'review', review: interrupted, revision: 1 }] });
    expect(html).toContain('继续核查');
    expect(html).not.toContain('review_timeout');
  });

  it('does not render a redundant supplement button below partial answers', () => {
    const markup = renderMessage({ ...original, missingSources: true, answerStatus: 'partial' });
    expect(markup).not.toContain('补取缺失资料');
  });

  it('links only confirmed structured tickers and explicit symbols instead of uppercase abbreviations like GPU or PC', () => {
    const techAnswer = '英伟达（NVDA）最初以 PC 和 GPU 起家，GAAP 口径下的 FCF 强劲，参考 $MSFT 与 0700.HK。';
    const markup = renderMessage({
      ...original,
      tickers: ['NVDA'],
      content: techAnswer,
      blocks: [{ id: 'answer', kind: 'text', content: techAnswer, revision: 0 }],
    });
    expect(markup).toContain('/dashboard/NVDA');
    expect(markup).toContain('/dashboard/MSFT');
    expect(markup).toContain('/dashboard/0700.HK');
    expect(markup).not.toContain('/dashboard/GPU');
    expect(markup).not.toContain('/dashboard/PC');
    expect(markup).not.toContain('/dashboard/GAAP');
    expect(markup).not.toContain('/dashboard/FCF');
  });

  it('sends a follow-up using the saved run and preserves the previous response', async () => {
    const store = useStore.getState();
    store.addMessage({ id: 'question', role: 'user', content: '请补全财务附表', timestamp: 1 });
    store.addMessage({ ...original, replyTo: 'question', missingSources: true, answerStatus: 'partial' });
    vi.spyOn(http, 'buildAuthHeaders').mockResolvedValue({});
    const posted = vi.fn(async (_url: string, init?: RequestInit) => new Response('data: ' + JSON.stringify({
      type: 'done', response: '补取后的结果', persistence_status: 'ephemeral', blocks: [],
    }) + '\n\n', { headers: { 'X-Run-Id': JSON.parse(String(init?.body)).run_id } }));
    vi.stubGlobal('fetch', posted);
    await useChatStream(store.sessionId).supplement(original.id);
    expect(posted).toHaveBeenCalledTimes(1);
    const request = JSON.parse(String(posted.mock.calls[0][1]?.body));
    expect(request.resume_from_run_id).toBe(original.runId);
    expect(request.query).toContain('请补全财务附表');
    expect(useStore.getState().messages.find((message) => message.id === original.id)?.content).toBe(answer);
    expect(useStore.getState().messages.at(-1)?.content).toBe('补取后的结果');
  });

  it('routes the revision button through the real chat sender and POST /api/execute with explicit review data', async () => {
    useStore.getState().addMessage({ id: 'question', role: 'user', content: '请核对价格并画图', timestamp: 1 });
    useStore.getState().addMessage(original);
    vi.spyOn(http, 'buildAuthHeaders').mockResolvedValue({});
    const posted = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return new Response('data: ' + JSON.stringify({ type: 'done', response: '追加的修订答案', persistence_status: 'ephemeral', blocks: [] }) + '\n\n',
        { headers: { 'X-Run-Id': body.run_id } });
    });
    vi.stubGlobal('fetch', posted);
    const chat = useChatStream(useStore.getState().sessionId);
    const element = ResearchReviewBlock({ review, answer, onRevise: () => chat.revise(original.id, review.review_id) });
    const button = findButton(element);
    expect(button).toBeDefined();
    await button!.props.onClick();
    expect(posted).toHaveBeenCalledTimes(1);
    const [url, init] = posted.mock.calls[0];
    expect(url).toContain('/api/execute');
    expect(init?.method).toBe('POST');
    const body = JSON.parse(String(init?.body));
    expect(body.query).toBe('按核查意见修订');
    expect(body.resume_from_run_id).toBe(original.runId);
    expect(body.review_revision).toEqual({ source_message_id: original.id, source_run_id: original.runId,
      review_id: review.review_id, answer, findings: review.findings, coverage: review.coverage });
    expect(body.client_assistant_message_id).not.toBe(original.id);
    expect(useStore.getState().messages.find((message) => message.id === original.id)?.content).toBe(answer);
    expect(useStore.getState().messages.at(-1)?.content).toBe('追加的修订答案');
  });
});
