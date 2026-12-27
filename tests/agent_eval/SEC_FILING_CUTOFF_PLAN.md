# FinSight 研究验证 P1 · 按指定日期查证美股历史公告

**本轮只交付一项能力。** 用户问「截至 2025 年 4 月 15 日，英伟达对 H20 损失怎么说？」时，研究工具应能取到当天公布的预计费用上限 55 亿美元。把截止日推进到 5 月 29 日，才可以用业绩附件中的实际费用 45 亿美元修正判断。[4 月 8-K 原文](https://www.sec.gov/Archives/edgar/data/1045810/000104581025000082/nvda-20250409.htm) · [5 月业绩附件](https://www.sec.gov/Archives/edgar/data/1045810/000104581025000115/q1fy26pr.htm)

## 直接交给 Codex

> 在 FinSight 仓库根目录读取 `AGENTS.md` 和 `tests/agent_eval/SEC_FILING_CUTOFF_PLAN.md`。直接执行第 1–5 步，先留存旧版结果，再补失败回归、实现两个 SEC 工具的截止日筛选与附件引用、运行测试和真实 SEC 验收。按第 5 步汇报。模型或登录不可用时，继续完成独立的工程验收，标明真实回答待测。保留已有工作，提交、推送和部署另行授权。

**工程通过条件**为离线回归全过、7 份目标公告的关键原文全部可读且可引用、8 个历史截面全部正确、越过截止日的记录为 0。一个执行者即可完成。真实模型只用于最后的产品验证，真人观察沿用[14 天验证计划](RESEARCH_VALIDATION.md)。

## 1. 留存现版结果

- [ ] 在仓库根目录用 PowerShell 7 执行下方命令。使用项目 Python 3.11+ 和[已有依赖](../../CONTRIBUTING.md#环境与启动)。联网只需已配置的 `SEC_USER_AGENT`。命令将文末核验脚本提取到本次独立目录，保留脚本和结果供改后对照。

```powershell
chcp 65001 > $null
$secPython = if (Test-Path './.venv/Scripts/python.exe') { './.venv/Scripts/python.exe' } else { 'python' }
$secPlan = Get-Content -Raw -Encoding utf8 -LiteralPath 'tests/agent_eval/SEC_FILING_CUTOFF_PLAN.md'
$secCode = [regex]::Match($secPlan, '(?ms)^```python\r?\n(.+?)^```\r?$')
if (-not $secCode.Success) { throw '缺少文末核验脚本' }
$secBatch = 'tmp/research-validation/sec-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
$secDir = New-Item -ItemType Directory -Path $secBatch -ErrorAction Stop
$secProbe = Join-Path $secDir.FullName 'verify_sec.py'
Set-Content -LiteralPath $secProbe -Encoding utf8 -Value $secCode.Groups[1].Value
Write-Output $secProbe
git status --short --branch
git rev-parse HEAD
& $secPython -B -X utf8 -m pytest -q backend/tests/test_sec_tools.py backend/tests/test_sec_material_content.py
if ($LASTEXITCODE -ne 0) { throw '先记录并定位原版测试失败' }
& $secPython -B -X utf8 $secProbe before
```

- [ ] 把基线提交、工作树差异和首次结果路径记入本批次 `run.md`。`before` 对每家公司查最新 50 条 8-K，要求读取正文。对照提交 `c5fd3e46` 时，目标排第 20–25 位，正文覆盖 0/7。旧版实测排名随新申报变化，照录实际值。先前在内存中裁剪索引得到的 7/7 仅用于设定预期。
- [ ] 如果已有可用的研究模型和测试账号，改动前从正常对话入口保留[六道原题](RESEARCH_VALIDATION.md#六道公开题)的首答、模型、构建号、耗时及引用。预检失败时保存一次错误，直接进入第 2 步。线上与本地分别记版本。

## 2. 用离线回归复现首处错误

对下面三组行为先写定向测试。用本地假响应替代 SEC 网络，走实际筛选、附件解析和工具封装。新测试名称包含 `filed_through`，方便单独重跑。

| 勾选 | 位置 | 可观察的断言 |
|---|---|---|
| [ ] | [清单与参数](../../backend/tests/test_sec_tools.py) | 在目标前放 50 条较新的同类申报，传 `limit=1` 仍取到截止日当天的目标。遗漏参数和 `null` 走原查询。非法日期在发请求前失败。混排 10-Q、10-K、8-K、修订件、缺日期和错位列，校验表单和每行编号。 |
| [ ] | [正文与附件](../../backend/tests/test_sec_material_content.py) | 事项日 4 月 9 日、申报日 4 月 15 日的文件在 14 日不可见，15 日可见。记录实际请求 URL，未来文件和附件请求数为零。两入口均执行六份正文上限，每份最多两个同申报附件。附件失败仍保留主文和其他成功附件。 |
| [ ] | [适配器](../../backend/tests/test_runtime_adapters.py) 与 [注册表](../../backend/tests/test_runtime_registry.py) | 两个工具对模型公开可选日期。相同标的不同日期的并发请求返回各自结果，同参复用。用 `read_data` 找回对应行，来源编号能指向实际读过的业绩附件。检查空结果、无效日期、供应商失败三种信封。 |

```powershell
& $secPython -B -X utf8 -m pytest -q backend/tests/test_sec_tools.py backend/tests/test_sec_material_content.py backend/tests/test_runtime_adapters.py backend/tests/test_runtime_registry.py -k filed_through
```

把首次失败的用例名和断言记入 `run.md`。若已有实现能通过某项，沿用已验证的路径。若收集到 0 项，先核对测试名和文件。

## 3. 沿原生研究工具实现

- [ ] **定义一个参数。** 在 [SecFilingsInput 与 SecMaterialEventsInput](../../backend/langchain_tools.py#L224)、[两个包装函数](../../backend/langchain_tools.py#L738)和底层函数末尾加可选 `filed_through: str | None = None`。描述写清 `YYYY-MM-DD`、含当日、依据 SEC 申报日。让模型根据问题传结构化参数。日期精度限于整日，盘中时点另行评估。
- [ ] **先筛选再截取。** 在 [get_sec_filings](../../backend/tools/sec.py#L588) 校验参数。仅接收能严格还原为原输入的 ISO 日历日期，空串、时间戳和无效日返回 `invalid_tool_arguments`。在 [_recent_filings](../../backend/tools/sec.py#L365) 的原循环按表单和 `filingDate <= filed_through` 过滤，再计入 `limit`。有截止日时排除缺失或非法申报日。按同一索引保留 `reportDate`、`acceptanceDateTime`、申报编号及原始链接。
- [ ] **复用读取预算。** [get_sec_material_events](../../backend/tools/sec.py#L703) 把实际指定的日期传给共用入口。省略日期时沿用已有调用签名，兼容四参调用方。保留列表默认 12 条、事件默认 10 条、列表上限 50 条、开启正文时事件上限 6 条及 [8-K 附件校验](../../backend/tools/sec.py#L562)。10-K、10-Q 分别读取筛选后最新一份的现有章节。
- [ ] **交付可以核对的来源。** 当前适配器会读取 `filings`，内部嵌套的 `exhibits` 链接会遗漏。在日期查询中，把已成功实读的附件按 URL 去重，使用已有 `sources` 字段向[来源适配器](../../backend/agent_runtime/adapters/normalize.py#L59)声明标题、发布者和原文 URL。核对[来源记录](../../backend/agent_runtime/data.py#L287)中的附件编号。主文与附件保留对应关系，失败附件保留结构化错误。仅把实际读到的内容作为正文证据。
- [ ] **说明覆盖范围。** 资料范围为 SEC `filings.recent`。历史查询回显截止日和范围，保留事件覆盖计数及 `exhaustive=false`。有效索引内没有匹配时返回空清单及 `status=empty`，提示仅检索了当前索引。获取索引失败返回 `error`。日期和申报编号的验收样本只进入测试或文末脚本。

改动集中在上述工具、包装和定向测试。复用[原生工具装配](../../backend/agent_runtime/financial_tools.py#L149)和[按参数缓存](../../backend/agent_runtime/registry.py#L196)。跟踪通知、首页聚合、全量历史归档、独立预测和冻结 US20 属于其他任务。

## 4. 复测同一批材料

- [ ] 在第 1 步的 PowerShell 窗口执行。若已换窗口，在仓库根目录恢复 `$secPython` 和第 1 步输出的 `$secProbe` 路径。每次运行生成独立 JSON。`after` 通过模型实际可见的工具参数发起八次查询，直接请求 SEC。

```powershell
& $secPython -B -X utf8 -m pytest -q backend/tests/test_sec_tools.py backend/tests/test_sec_material_content.py
if ($LASTEXITCODE -ne 0) { throw '先处理 SEC 定向回归' }
& $secPython -B -X utf8 -m pytest -q backend/tests/test_runtime_adapters.py backend/tests/test_runtime_registry.py backend/tests/test_conversation_router.py
if ($LASTEXITCODE -ne 0) { throw '先处理工具合同和旧调用方回归' }
git diff --check
if ($LASTEXITCODE -ne 0) { throw '检查本轮差异' }
& $secPython -B -X utf8 $secProbe after
```

表中只统计指定的七份申报。一个截面可以同时返回其他较早的合规文件。正文覆盖按唯一申报编号去重，截面通过要求当时应见的目标全部可读、可引用，全部返回行符合截止日。

| 标的 | 截止日 | 应见目标数 | 原文要证明的事实 |
|---|---|---:|---|
| AAPL | 2024-05-03 | 1 | [Q2 单季表](https://www.sec.gov/Archives/edgar/data/320193/000032019324000067/a8-kex991q2202403302024.htm) 可复算服务增长填补产品下滑的 42.03% |
| AAPL | 2024-08-02 | 2 | Q2 和 [Q3 单季表](https://www.sec.gov/Archives/edgar/data/320193/000032019324000080/a8-kex991q3202406292024.htm)，Q3 剔除 iPad 后其余产品同比减少 3.91 亿美元 |
| NVDA | 2025-04-14 | 1 | 只有 [2 月指引](https://www.sec.gov/Archives/edgar/data/1045810/000104581025000021/q4fy25pr.htm)，H20 预警仍未申报 |
| NVDA | 2025-04-15 | 2 | 指引及 H20 预警，预计费用最多约 55 亿美元 |
| NVDA | 2025-05-29 | 3 | 新增实际费用 45 亿美元，GAAP 60.5%、Non-GAAP 61.0%、额外剔除后 71.3% |
| AMD | 2025-04-15 | 0 | 两份 MI308 目标文件均在未来，允许返回其他已申报 8-K |
| AMD | 2025-04-16 | 1 | [MI308 预警](https://www.sec.gov/Archives/edgar/data/2488/000000248825000039/amd-20250415.htm) 预计费用最多约 8 亿美元 |
| AMD | 2025-08-05 | 2 | 新增 [Q2 业绩附件](https://www.sec.gov/Archives/edgar/data/2488/000000248825000106/q22025991.htm)，当季实际费用约 8 亿美元 |

若联网受阻，记录失败公司、日期和结构化错误，继续跑离线项。出现未来泄漏、旧调用退化或来源指错时暂停候选，按失败断言复现，仅修正本次差异，再重跑第 4 步。SEC 历史索引发生滚动时，核对目标编号是否仍在 `recent`，记录缺口和实际分母。

## 5. 交付和下一步决策

- [ ] **工具验收。** 回读 JSON，逐条打开七个来源核对原表行列、费用的预估与实际口径。脚本核对结构、原文片段和链接。把缺失编号、越界记录和引用错误写入本批次 `run.md`。
- [ ] **产品验证。** 候选版本有可用模型时，用正常对话入口 `/api/execute` 跑 [Q1–Q6 及苹果续研](RESEARCH_VALIDATION.md#六道公开题)，保留首答及模型实际工具参数。记录模型是否主动传日期、原文能否点开、判断能否复算。Q6 先发原题，再明确限定 Products 子品类，分别记录。真正的跨轮复核从找回 Q1 原回答开始。
- [ ] **决策。** 工程通过且产品达到 5/6、Q1/Q2/Q6 全过、严重错误为零时，再进入跨季度续研验证。若工具通过但答案失分，按首次差异定位选参、回读、计算或引用。如果模型受阻，交付工程证据和待测题号，下一步从 Q1 恢复。真人样本按实际人数填写。

```text
提交与构建 / 测试环境 / 证据目录：
首个失败用例 / 修复位置：
定向测试及集成测试通过数 / 失败数：
原版正文 __/7 → 候选正文 __/7，候选可引用 __/7：
历史截面 __/8，未来记录 __ 条，缺失编号及原因：
真实模型与版本 / 题目完成、失败、未测 / 严重错误：
Q1 续研结果 / 真人样本数 / 下一个动作：
```

## 附录 · 真实 SEC 核验脚本

第 1 步自动提取。三家公司的编号、文件名和原文片段只用于验证返回结果。退出码 0 表示基线成功采集或候选通过，1 表示候选有差异，2 表示工具或数据采集失败。仅保存公开定位信息和核验结果。

```python
import json
import sys
from datetime import date, datetime
from pathlib import Path

sys.path.insert(0, str(Path.cwd()))
from backend.agent_runtime.config import load_local_config
from backend.agent_runtime.financial_tools import financial_tools

dates = {
    'AAPL': ['2024-05-03', '2024-08-02'],
    'NVDA': ['2025-04-14', '2025-04-15', '2025-05-29'],
    'AMD': ['2025-04-15', '2025-04-16', '2025-08-05'],
}
targets = {
    'AAPL': {
        '0000320193-24-000067': ('2024-05-02', 'a8-kex991q2202403302024.htm', ['66,886', '73,929', '23,867', '20,907']),
        '0000320193-24-000080': ('2024-08-01', 'a8-kex991q3202406292024.htm', ['61,564', '60,584', '7,162', '5,791', '24,213', '21,213']),
    },
    'NVDA': {
        '0001045810-25-000021': ('2025-02-26', 'q4fy25pr.htm', ['43.0 billion', '70.6%', '71.0%']),
        '0001045810-25-000082': ('2025-04-15', 'nvda-20250409.htm', ['H20', '5.5 billion']),
        '0001045810-25-000115': ('2025-05-28', 'q1fy26pr.htm', ['4.5 billion', '60.5%', '61.0%', '71.3%']),
    },
    'AMD': {
        '0000002488-25-000039': ('2025-04-16', 'amd-20250415.htm', ['MI308', '800 million']),
        '0000002488-25-000106': ('2025-08-05', 'q22025991.htm', ['MI308', '800 million']),
    },
}


def valid_day(value, through):
    try:
        return date.fromisoformat(value).isoformat() == value and value <= through
    except (TypeError, ValueError):
        return False


def measure(tool, ticker, through):
    args = dict(ticker=ticker, forms='8-K', limit=50, include_content=True)
    if through:
        args['filed_through'] = through
    result = tool.invoke(tool.validate(args))
    data = result.get('data') or {}
    rows = data.get('filings') or []
    if result['status'] != 'ok' or not rows:
        code = (result.get('error') or {}).get('code') or 'empty_index'
        return {'args': args, 'error': code}
    expected = {key for key, entry in targets[ticker].items() if not through or entry[0] <= through}
    sources = {item.get('url') for item in result['sources']}
    found, ranks, invalid, attempts = {}, {}, [], []
    for rank, row in enumerate(rows, 1):
        key = row.get('accession_number')
        day = row.get('filing_date')
        if 'content_read' in row:
            attempts.append([rank, row['content_read'], row.get('content_error')])
        if through and not valid_day(day, through):
            invalid.append([key, day])
            continue
        if key not in targets[ticker]:
            continue
        ranks[key] = rank
        filed, filename, terms = targets[ticker][key]
        if day != filed or key not in expected:
            invalid.append([key, day])
            continue
        if row.get('content_read') is not True:
            continue
        directory = f"https://www.sec.gov/Archives/edgar/data/{int(data['cik'])}/{key.replace('-', '')}/"
        for doc in [row, *row.get('exhibits', [])]:
            url = doc.get('source_url') or ''
            if url != directory + filename or doc.get('accession_number') != key:
                continue
            if doc.get('content_read') is True and all(term in (doc.get('body') or '') for term in terms):
                found[key] = url
    return {'args': args, 'ranks': ranks, 'attempts': attempts, 'read': found, 'invalid': invalid,
            'missing': sorted(expected - found.keys()), 'uncited': sorted(k for k, url in found.items() if url not in sources)}


phase = sys.argv[1]
if phase not in ('before', 'after'):
    raise SystemExit(2)
load_local_config()
tool = financial_tools().get('get_sec_filings')
if tool is None or (phase == 'after' and 'filed_through' not in tool.parameters['properties']):
    print('工具未启用或候选参数尚未注册')
    raise SystemExit(2)
reports = []
for ticker, days in dates.items():
    cutoffs = days if phase == 'after' else [None]
    for through in cutoffs:
        try:
            reports.append(measure(tool, ticker, through))
        except Exception as exc:
            reports.append({'ticker': ticker, 'through': through, 'error': type(exc).__name__})

read = {key for report in reports for key in report.get('read', {})}
cited = {key for report in reports for key in report.get('read', {}) if key not in report['uncited']}
errors = [report for report in reports if 'error' in report]
summary = {'phase': phase, 'read': len(read), 'cited': len(cited), 'errors': len(errors)}
if phase == 'after':
    summary['passed'] = sum(
        'error' not in r and not r['missing'] and not r['invalid'] and not r['uncited'] and len(r['attempts']) <= 6
        for r in reports
    )
target = Path(__file__).with_name(f'{phase}-{datetime.now():%Y%m%d-%H%M%S-%f}.json')
with target.open('x', encoding='utf-8') as output:
    json.dump({'summary': summary, 'reports': reports}, output, ensure_ascii=False, indent=2)
print(summary, target)
if errors:
    raise SystemExit(2)
if phase == 'after' and (summary['passed'] != 8 or len(cited) != 7):
    raise SystemExit(1)
```
