import { lazy, Suspense, type ComponentProps } from 'react';
import type ReactECharts from 'echarts-for-react';

type WrapperProps = ComponentProps<typeof ReactECharts>;
type InitOptions = NonNullable<Parameters<typeof import('echarts').init>[2]>;
export type ChartProps = Omit<WrapperProps, 'opts'> & {
  opts?: Omit<NonNullable<WrapperProps['opts']>, 'locale'> & Pick<InitOptions, 'locale'>;
};
const ChartRuntime = lazy(() => import('./EChartRuntime'));

/** 引擎仅在真实图表挂载时加载，首屏不预载图表供应商包。 */
export default function EChart(props: ChartProps) {
  return (
    <Suspense fallback={
      <div role="status" aria-busy="true"
        className={`echarts-for-react animate-pulse bg-t-elevated ${props.className ?? ''}`}
        style={{ height: 300, ...props.style }} />
    }>
      <ChartRuntime {...props} />
    </Suspense>
  );
}
