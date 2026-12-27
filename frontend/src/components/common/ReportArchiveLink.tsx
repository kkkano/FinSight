import { FileText } from 'lucide-react';
import { Link } from 'react-router-dom';

import type { ReportQuality } from '../../types';
import { buildHistoryReportHref } from '../../utils/reportLinkage';
import { getQualityAnswerStatus } from '../report/ReportPresentation';

type ReportArchiveLinkProps = {
  reportId: string;
  quality?: ReportQuality;
};

export function ReportArchiveLink({ reportId, quality }: ReportArchiveLinkProps) {
  if (!reportId?.trim() || quality?.publishable === false || getQualityAnswerStatus(quality) === 'blocked') return null;

  return (
    <Link to={buildHistoryReportHref(reportId)} data-testid={`chat-report-history-${reportId}`}>
      <FileText size={15} />查看已保存的报告
    </Link>
  );
}
