import type { ArchEdge, ArchNode, DiffTag, EdgeKind } from '../types';
import { getDomainProfile } from './domainProfiles';

export interface ExportZoneRect {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  tintFill: string;
  tintStroke: string;
  badgeBg: string;
  badgeText: string;
}

export interface ExportNodeRect {
  node: ArchNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GraphExportResult {
  saved: boolean;
  cancelled?: boolean;
  path?: string;
  method: 'desktop' | 'browser';
}

const DIFF_COLORS: Record<
  DiffTag,
  {
    bar: string;
    cardBg: string;
    cardStroke: string;
    cardDash?: string;
    badgeBg: string;
    badgeText: string;
    primary: boolean;
  }
> = {
  proposed: {
    bar: '#4f46e5',
    cardBg: '#ffffff',
    cardStroke: '#c7d2fe',
    badgeBg: '#eef2ff',
    badgeText: '#4338ca',
    primary: true,
  },
  modified: {
    bar: '#d97706',
    cardBg: '#ffffff',
    cardStroke: '#fde68a',
    badgeBg: '#fffbeb',
    badgeText: '#b45309',
    primary: true,
  },
  io: {
    bar: '#0d9488',
    cardBg: '#ffffff',
    cardStroke: '#99f6e4',
    badgeBg: '#f0fdfa',
    badgeText: '#0f766e',
    primary: true,
  },
  backbone: {
    bar: '#94a3b8',
    cardBg: '#faf9f6',
    cardStroke: '#d6cec0',
    badgeBg: '#f1f5f9',
    badgeText: '#475569',
    primary: false,
  },
  loss: {
    bar: '#e11d48',
    cardBg: '#fff8f9',
    cardStroke: '#fda4af',
    cardDash: '5 3',
    badgeBg: '#fff1f2',
    badgeText: '#be123c',
    primary: false,
  },
};

const EDGE_COLORS: Record<EdgeKind, { stroke: string; dash: string; width: number }> = {
  flow: { stroke: '#475569', dash: '', width: 2.1 },
  skip: { stroke: '#6366f1', dash: '6 4', width: 1.65 },
  cross: { stroke: '#0d9488', dash: '3 3', width: 1.65 },
  loss: { stroke: '#e11d48', dash: '4 4', width: 1.6 },
};

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncateChars(s: string, max: number): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function cleanOneLineSummary(summary?: string | null, max = 30): string {
  const raw = (summary || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const first = raw.split(/[。！？\n]/)[0]?.trim() || raw;
  return truncateChars(first.replace(/[；;,，:：]+$/g, ''), max);
}

export function buildArchitectureSvgString(params: {
  title: string;
  direction: 'LR' | 'TB';
  zones: ExportZoneRect[];
  nodes: ExportNodeRect[];
  edges: ArchEdge[];
  domain?: string | null;
}): string {
  const { title, direction, zones, nodes, edges, domain } = params;
  if (nodes.length === 0) return '';

  const profile = getDomainProfile(domain);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const z of zones) {
    minX = Math.min(minX, z.x);
    minY = Math.min(minY, z.y);
    maxX = Math.max(maxX, z.x + z.width);
    maxY = Math.max(maxY, z.y + z.height);
  }
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }

  const pad = 48;
  const headerH = title ? 48 : 14;
  const footerH = 38;
  const width = Math.max(480, Math.ceil(maxX - minX + pad * 2));
  const height = Math.max(300, Math.ceil(maxY - minY + pad * 2 + headerH + footerH));
  const offsetX = pad - minX;
  const offsetY = pad + headerH - minY;

  const nodeById = new Map<string, ExportNodeRect>();
  for (const n of nodes) nodeById.set(n.node.id, n);

  const fontStack = 'Inter, Microsoft YaHei UI, Segoe UI, sans-serif';
  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
  );
  lines.push('<defs>');
  for (const [kind, cfg] of Object.entries(EDGE_COLORS)) {
    lines.push(
      `  <marker id="arrow-${kind}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${cfg.stroke}"/></marker>`
    );
  }
  lines.push(
    '  <filter id="card-shadow" x="-8%" y="-8%" width="116%" height="124%"><feDropShadow dx="0" dy="2" stdDeviation="3.5" flood-color="#1a1c1e" flood-opacity="0.07"/></filter>'
  );
  lines.push('</defs>');

  // Archival paper canvas background
  lines.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#FAF9F6"/>`);

  // Title bar
  if (title) {
    lines.push(
      `<text x="${pad}" y="${pad - 6}" font-family="${fontStack}" font-size="16" font-weight="700" fill="#1A1C1E">${escXml(title)}</text>`
    );
    lines.push(
      `<line x1="${pad}" y1="${pad + 10}" x2="${width - pad}" y2="${pad + 10}" stroke="#E8E3D9" stroke-width="1"/>`
    );
  }

  // Zones
  for (const z of zones) {
    const zx = z.x + offsetX;
    const zy = z.y + offsetY;
    lines.push(
      `<rect x="${zx}" y="${zy}" width="${z.width}" height="${z.height}" rx="16" fill="${z.tintFill}" stroke="${z.tintStroke}" stroke-width="1.4" stroke-dasharray="6 4"/>`
    );
    const labelText = truncateChars(z.label, 28);
    const pillW = Math.min(z.width - 28, Math.max(88, labelText.length * 10.5 + 24));
    lines.push(
      `<rect x="${zx + 14}" y="${zy + 12}" width="${pillW}" height="24" rx="12" fill="${z.badgeBg}" stroke="${z.tintStroke}" stroke-width="1"/>`
    );
    lines.push(
      `<text x="${zx + 25}" y="${zy + 28}" font-family="${fontStack}" font-size="11" font-weight="600" fill="${z.badgeText}">${escXml(labelText)}</text>`
    );
  }

  // Edges (smooth cubic flow curves differentiated by primary vs auxiliary stroke weights)
  for (const e of edges) {
    const src = nodeById.get(e.source);
    const dst = nodeById.get(e.target);
    if (!src || !dst) continue;
    const style = EDGE_COLORS[e.kind] ?? EDGE_COLORS.flow;

    const sx =
      direction === 'LR' ? src.x + offsetX + src.width : src.x + offsetX + src.width / 2;
    const sy =
      direction === 'LR' ? src.y + offsetY + src.height / 2 : src.y + offsetY + src.height;
    const tx = direction === 'LR' ? dst.x + offsetX : dst.x + offsetX + dst.width / 2;
    const ty = direction === 'LR' ? dst.y + offsetY + dst.height / 2 : dst.y + offsetY;

    let d = '';
    if (direction === 'LR') {
      const midX = (sx + tx) / 2;
      d = `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`;
    } else {
      const midY = (sy + ty) / 2;
      d = `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`;
    }

    lines.push(
      `<path d="${d}" fill="none" stroke="${style.stroke}" stroke-width="${style.width}" ${
        style.dash ? `stroke-dasharray="${style.dash}"` : ''
      } marker-end="url(#arrow-${e.kind})"/>`
    );

    if (e.label) {
      const lx = (sx + tx) / 2;
      const ly = (sy + ty) / 2;
      const lbl = truncateChars(e.label, 20);
      const bw = Math.max(46, lbl.length * 7.4 + 14);
      lines.push(
        `<rect x="${lx - bw / 2}" y="${ly - 10}" width="${bw}" height="19" rx="9.5" fill="#FFFFFF" fill-opacity="0.96" stroke="#E2DCD2" stroke-width="1"/>`
      );
      lines.push(
        `<text x="${lx}" y="${ly + 3}" text-anchor="middle" font-family="${fontStack}" font-size="10" font-weight="600" fill="${style.stroke}">${escXml(lbl)}</text>`
      );
    }
  }

  // Low-density Node Cards (accent bar + semantic badge + primary title + 1-line core role)
  for (const item of nodes) {
    const { node, width: nw, height: nh } = item;
    const nx = item.x + offsetX;
    const ny = item.y + offsetY;
    const c = DIFF_COLORS[node.diff_tag] ?? DIFF_COLORS.backbone;
    const tagLabel = profile.graph.diffTags[node.diff_tag]?.label ?? node.diff_tag;
    const barW = c.primary ? 4 : 2.5;

    lines.push(
      `<g${c.primary ? ' filter="url(#card-shadow)"' : ''}><rect x="${nx}" y="${ny}" width="${nw}" height="${nh}" rx="12" fill="${c.cardBg}" stroke="${c.cardStroke}" stroke-width="${c.primary ? 1.3 : 1.1}"${c.cardDash ? ` stroke-dasharray="${c.cardDash}"` : ''}/></g>`
    );
    // Left vertical accent indicator
    lines.push(
      `<rect x="${nx}" y="${ny + 8}" width="${barW}" height="${Math.max(16, nh - 16)}" rx="${barW / 2}" fill="${c.bar}"/>`
    );
    // Restrained semantic tag
    const badgeW = Math.max(52, tagLabel.length * 10 + 14);
    lines.push(
      `<rect x="${nx + 14}" y="${ny + 11}" width="${badgeW}" height="18" rx="5" fill="${c.badgeBg}"/>`
    );
    lines.push(
      `<text x="${nx + 14 + badgeW / 2}" y="${ny + 23.5}" text-anchor="middle" font-family="${fontStack}" font-size="9.5" font-weight="600" fill="${c.badgeText}">${escXml(tagLabel)}</text>`
    );
    // Primary Title
    const titleStr = truncateChars(node.label, 24);
    lines.push(
      `<text x="${nx + 14}" y="${ny + 52}" font-family="${fontStack}" font-size="13" font-weight="${c.primary ? 700 : 600}" fill="#1A1C1E">${escXml(titleStr)}</text>`
    );
    // One-line core role summary
    const roleStr = cleanOneLineSummary(node.summary, 28);
    if (roleStr && nh >= 82) {
      lines.push(
        `<text x="${nx + 14}" y="${ny + 74}" font-family="${fontStack}" font-size="11" font-weight="400" fill="#5C646E">${escXml(roleStr)}</text>`
      );
    }
  }

  // Subtle editorial legend footer
  const footerY = height - 16;
  const legendTags: DiffTag[] = ['proposed', 'modified', 'io', 'backbone', 'loss'];
  let lx = pad;
  for (const tag of legendTags) {
    const c = DIFF_COLORS[tag];
    const lbl = profile.graph.diffTags[tag]?.label ?? tag;
    lines.push(`<circle cx="${lx + 4}" cy="${footerY - 3.5}" r="3.5" fill="${c.bar}"/>`);
    lines.push(
      `<text x="${lx + 12}" y="${footerY}" font-family="${fontStack}" font-size="10" fill="#64748B">${escXml(lbl)}</text>`
    );
    lx += lbl.length * 10.5 + 26;
  }

  lines.push('</svg>');
  return lines.join('\n');
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 15000);
}

function safeFilename(title: string, ext: string): string {
  const base = (title || 'architecture-graph')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .slice(0, 60)
    .trim();
  return `${base || 'architecture-graph'}.${ext}`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('编码图片数据失败'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error('读取导出图像数据失败'));
    reader.readAsDataURL(blob);
  });
}

export async function downloadArchitectureSvg(
  svgString: string,
  title: string
): Promise<GraphExportResult> {
  const filename = safeFilename(title, 'svg');
  const desktopApi = typeof window !== 'undefined' ? window.pywebview?.api : undefined;

  if (desktopApi?.save_text_file) {
    const res = await desktopApi.save_text_file(filename, svgString);
    if (res?.error) throw new Error(res.error);
    return {
      saved: Boolean(res?.saved),
      cancelled: Boolean(res?.cancelled),
      path: res?.path,
      method: 'desktop',
    };
  }

  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  if (desktopApi?.save_base64_file) {
    const b64 = await blobToBase64(blob);
    const res = await desktopApi.save_base64_file(filename, b64, 'svg');
    if (res?.error) throw new Error(res.error);
    return {
      saved: Boolean(res?.saved),
      cancelled: Boolean(res?.cancelled),
      path: res?.path,
      method: 'desktop',
    };
  }

  triggerBrowserDownload(blob, filename);
  return { saved: true, method: 'browser' };
}

export async function downloadArchitecturePng(
  svgString: string,
  title: string
): Promise<GraphExportResult> {
  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('SVG 转换 PNG 失败'));
      el.src = svgUrl;
    });
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, img.naturalWidth * scale);
    canvas.height = Math.max(1, img.naturalHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持 Canvas 导出');
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error('生成 PNG 图像数据失败'));
        },
        'image/png',
        1.0
      );
    });

    const filename = safeFilename(title, 'png');
    const desktopApi = typeof window !== 'undefined' ? window.pywebview?.api : undefined;
    if (desktopApi?.save_base64_file) {
      const b64 = await blobToBase64(pngBlob);
      const res = await desktopApi.save_base64_file(filename, b64, 'png');
      if (res?.error) throw new Error(res.error);
      return {
        saved: Boolean(res?.saved),
        cancelled: Boolean(res?.cancelled),
        path: res?.path,
        method: 'desktop',
      };
    }

    triggerBrowserDownload(pngBlob, filename);
    return { saved: true, method: 'browser' };
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
