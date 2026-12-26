import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Loader2, Target } from 'lucide-react';
import { Link } from 'react-router-dom';
import { usePredictionGeneration } from '../../hooks/usePredictionGeneration';
import { usePredictionDetail } from '../../hooks/usePredictionHistory';
import type { MessageRef } from '../../hooks/useResearchLibrary';
import { useStore } from '../../store/useStore';
import { researchLink } from '../../utils/researchLinks';

export function PredictionAction({ symbol, reference }: { symbol: string; reference?: MessageRef }) {
  const owner = useStore((s) => s.authIdentity?.userId);
  const [reviewing, setReviewing] = useState(false);
  const original = useStore((s) => reference && s.sessionId === reference.session_id
    ? s.messages.find((item) => item.id === reference.message_id) : undefined);
  const client = useQueryClient();
  const task = usePredictionGeneration(symbol, () => {
    void client.invalidateQueries({ queryKey: ['predictions', owner] });
    void client.invalidateQueries({ queryKey: ['research-library', owner] });
  });
  const id = task.phase === 'succeeded' ? task.run?.prediction_id : null;
  const detail = usePredictionDetail(id);
  const actual = detail.data?.research_ref;
  const matched = reference && actual && actual.session_id === reference.session_id && actual.message_id === reference.message_id;
  if (!owner || !symbol) return null;
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-t-text2">
    {id && detail.data ? <>
      <span role="status">{task.reused || (reference && !matched) ? '已有该日线预测' : '已记录日线预测'} · {matched ? '基于本次研究' : actual ? '来自原研究' : '未关联原研究'}</span>
      {actual && <Link className="text-t-accent" to={researchLink(actual)}>查看原研究</Link>}
      <Link className="text-t-accent" to={researchLink({ kind: 'prediction', prediction_id: id })}>查看判断与复盘</Link>
    </> : detail.isError ? <button type="button" className="text-t-accent" onClick={() => void detail.refetch()}>已生成，重试读取判断</button>
      : reviewing ? <section className="max-w-md space-y-2 rounded-xl border border-t-border bg-t-surface p-3 text-left leading-5" aria-label="确认预测规则">
        <h3 className="font-semibold text-t-text">记录 {symbol} 的个人预测</h3>
        <p>{original ? `引用 ${new Date(original.timestamp).toLocaleDateString('zh-CN')} 的回答` : '独立生成'}，以生成时可核实的最新交易日日线为准。已有同一行情日的判断时会打开原记录。</p>
        <p>方向预测按入场、失效、止损与目标的触发顺序核对。同一天触及目标和止损，按止损计。区间预测逐日核对随后十个交易日的收盘价。</p>
        <div className="flex gap-3">
          <button type="button" className="design-ghost text-t-accent" onClick={() => { setReviewing(false); void task.generate(reference); }}>确认生成并记录</button>
          <button type="button" className="design-ghost" onClick={() => setReviewing(false)}>取消</button>
        </div>
      </section>
      : <button type="button" className="design-ghost gap-1.5" disabled={task.isGenerating || detail.isLoading}
        onClick={() => { if (task.phase === 'timed_out') void task.resume(); else setReviewing(true); }}>
        {task.isGenerating || detail.isLoading ? <><Loader2 size={14} className="animate-spin" />正在读取日线判断…</>
          : <><Target size={14} />{task.phase === 'timed_out' ? '继续查看进度' : `生成并记录 ${symbol} 日线预测`}</>}
      </button>}
    {task.failure && <span role="alert" className="text-fin-danger">{task.failure.message}</span>}
  </div>;
}
