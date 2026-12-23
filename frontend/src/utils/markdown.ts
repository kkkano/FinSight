interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

const SKIP_STRONG_PARENTS = new Set([
  'code',
  'inlineCode',
  'html',
  'link',
  'linkReference',
]);

const STRONG_SPLIT = /(?<!\*)\*\*(?!\*)/;

type InlineToken = { kind: 'marker' } | { kind: 'node'; node: MdNode };

function hasMeaningfulContent(tokens: InlineToken[]): boolean {
  return tokens.some((token) => {
    if (token.kind !== 'node') return false;
    if (token.node.type !== 'text') return true;
    return Boolean(token.node.value && token.node.value.trim());
  });
}

function trimEdgeSpaces(nodes: MdNode[]): MdNode[] {
  if (!nodes.length) return nodes;
  const copy = nodes.map((item) => (item.type === 'text' ? { ...item } : item));
  if (copy[0].type === 'text' && typeof copy[0].value === 'string') {
    copy[0].value = copy[0].value.replace(/^[ \t]+/, '');
  }
  const last = copy[copy.length - 1];
  if (last.type === 'text' && typeof last.value === 'string') {
    last.value = last.value.replace(/[ \t]+$/, '');
  }
  return copy.filter((item) => item.type !== 'text' || Boolean(item.value));
}

function mergeAdjacentText(nodes: MdNode[]): MdNode[] {
  const merged: MdNode[] = [];
  for (const node of nodes) {
    const prev = merged[merged.length - 1];
    if (node.type === 'text' && prev?.type === 'text') {
      prev.value = `${prev.value || ''}${node.value || ''}`;
    } else {
      merged.push(node);
    }
  }
  return merged;
}

function containsCorruptedStrong(node: MdNode): boolean {
  if (node.type === 'text') {
    return typeof node.value === 'string' && STRONG_SPLIT.test(node.value);
  }
  if (SKIP_STRONG_PARENTS.has(node.type) || !Array.isArray(node.children)) return false;
  return node.children.some((child) => child.type === 'strong' || containsCorruptedStrong(child));
}

function pushTextTokens(value: string, tokens: InlineToken[]): void {
  const parts = value.split(STRONG_SPLIT);
  parts.forEach((part, idx) => {
    if (part) tokens.push({ kind: 'node', node: { type: 'text', value: part } });
    if (idx < parts.length - 1) tokens.push({ kind: 'marker' });
  });
}

function unwrapStrongNode(node: MdNode, tokens: InlineToken[]): void {
  tokens.push({ kind: 'marker' });
  for (const child of node.children || []) {
    if (child.type === 'text' && typeof child.value === 'string' && STRONG_SPLIT.test(child.value)) {
      pushTextTokens(child.value, tokens);
    } else if (child.type === 'strong') {
      unwrapStrongNode(child, tokens);
    } else {
      fixStrongInChildren(child);
      tokens.push({ kind: 'node', node: child });
    }
  }
  tokens.push({ kind: 'marker' });
}

function fixStrongInChildren(parent: MdNode): void {
  if (!Array.isArray(parent.children) || SKIP_STRONG_PARENTS.has(parent.type)) return;

  // CommonMark 在中文标点紧贴 ** 时会出现两类损坏：
  // 1) 文本节点残留未解析的 **；
  // 2) 跨段误配成 strong 嵌套 strong（如 **A。**B**“C”** 变成 <strong>A。<strong>B</strong>“C”</strong>）。
  const needsRepair = parent.children.some(
    (child) =>
      (child.type === 'text' && typeof child.value === 'string' && STRONG_SPLIT.test(child.value))
      || (child.type === 'strong' && containsCorruptedStrong(child)),
  );

  if (!needsRepair) {
    for (const child of parent.children) {
      if (child.type !== 'strong') fixStrongInChildren(child);
    }
    return;
  }

  const tokens: InlineToken[] = [];
  for (const child of parent.children) {
    if (child.type === 'text' && typeof child.value === 'string' && STRONG_SPLIT.test(child.value)) {
      pushTextTokens(child.value, tokens);
    } else if (child.type === 'strong') {
      // 同层出现未解析的 ** 或嵌套 strong 时，展开该层所有 strong 重新按原始顺序配对
      unwrapStrongNode(child, tokens);
    } else {
      fixStrongInChildren(child);
      tokens.push({ kind: 'node', node: child });
    }
  }

  const out: MdNode[] = [];
  let openIdx = -1;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.kind === 'marker') {
      if (openIdx < 0) {
        openIdx = i;
      } else {
        const inner = tokens.slice(openIdx + 1, i);
        const crossesDoubleNewline = inner.some(
          (item) => item.kind === 'node' && item.node.type === 'text' && /\n\s*\n/.test(item.node.value || ''),
        );
        if (hasMeaningfulContent(inner) && !crossesDoubleNewline) {
          const innerNodes = trimEdgeSpaces(
            inner.filter((item): item is { kind: 'node'; node: MdNode } => item.kind === 'node').map((item) => item.node),
          );
          if (innerNodes.length) {
            out.push({ type: 'strong', children: innerNodes });
          } else {
            out.push({ type: 'text', value: '****' });
          }
          openIdx = -1;
        } else {
          out.push({ type: 'text', value: '**' });
          for (const item of inner) {
            if (item.kind === 'node') out.push(item.node);
          }
          openIdx = i;
        }
      }
    } else if (openIdx < 0) {
      out.push(token.node);
    }
  }

  // 流式尚未闭合的单个 ** 原样保留
  if (openIdx >= 0) {
    out.push({ type: 'text', value: '**' });
    for (let i = openIdx + 1; i < tokens.length; i += 1) {
      const item = tokens[i];
      if (item.kind === 'node') out.push(item.node);
    }
  }

  parent.children = mergeAdjacentText(out);
}

/** 修复 CommonMark 在中文标点/符号紧贴 ** 时的加粗解析失败与跨段误配，不触碰代码块和链接地址。 */
export function remarkFixCjkStrong() {
  return (tree: MdNode) => {
    fixStrongInChildren(tree);
  };
}

export const normalizeMarkdown = (value: string): string => {
  if (!value) return '';
  let output = value;
  // Fix compacted Markdown tables emitted on a single line.
  if (/\|[-:]{3,}\|/.test(output)) {
    output = output.replace(/\|\s+\|/g, '|\n|');
  }
  return output;
};
