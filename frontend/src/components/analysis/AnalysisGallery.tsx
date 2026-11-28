/**
 * Result gallery for the /analysis landing state.
 *
 * Two marquee rows scroll the figures an analysis run produces — the charts
 * themselves, exported from the live page by scripts/analysis_gallery/, not
 * screen captures. Each card keeps the figure's own aspect ratio, so a 7.4:1
 * forest strip and a 0.6:1 boxplot both read cleanly. Hovering pauses the
 * stream (and reveals the PNG / SVG buttons); clicking opens a full-screen
 * viewer with ← / → and Esc.
 *
 * The manifest (gallery.json) is written by scripts/analysis_gallery/publish_gallery.py.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Modal, Typography } from 'antd';
import { DownloadOutlined, LeftOutlined, RightOutlined } from '@ant-design/icons';

const { Text } = Typography;

const BASE = '/clinomicscope/docs/analysis/gallery';
const FALLBACK_RATIO = 1.6;

interface GalleryItem {
  id: string;
  example: string;
  tab: string;
  tabLabel: string;
  label: string;
  w: number;
  h: number;
  thumb: string | null;
  svg: string | null;
  png: string | null;
}

const saveUrl = (url: string, name: string) => {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
};

/** PNG-only figures (the WebGL 3D embedding) still get an SVG download: the
 *  raster is wrapped in an SVG container so the file opens in a vector editor. */
const pngAsSvg = async (url: string, w: number, h: number, name: string) => {
  const blob = await (await fetch(url)).blob();
  const b64 = await new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] ?? '');
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" `
    + `width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`
    + `<image width="${w}" height="${h}" xlink:href="data:image/png;base64,${b64}"/></svg>`;
  saveUrl(URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })), name);
};

/** The width follows the figure's own ratio; the row height and the cap live in
 *  CSS (--gal-row-h / --gal-max-w) so phones scale the whole strip down. */
const cardStyle = (item: GalleryItem): React.CSSProperties => {
  const ratio = item.w > 0 && item.h > 0 ? item.w / item.h : FALLBACK_RATIO;
  const clamped = Math.min(Math.max(ratio, 0.5), 8);
  return {
    width: `min(calc(var(--gal-row-h) * ${clamped.toFixed(3)}), var(--gal-max-w))`,
  } as React.CSSProperties;
};

const GalleryCard: React.FC<{
  item: GalleryItem;
  onOpen: () => void;
  download: (item: GalleryItem, fmt: 'png' | 'svg') => void;
}> = ({ item, onOpen, download }) => (
  <figure
    className="analysis-gallery-card"
    style={cardStyle(item)}
    onClick={onOpen}
    title={item.label || item.tabLabel}
  >
    {item.thumb
      ? <img src={`${BASE}/${item.thumb}`} alt={item.label || `${item.tabLabel} figure`} loading="lazy" decoding="async" />
      : <div className="analysis-gallery-skeleton" aria-hidden />}
    <div className="analysis-gallery-actions" onClick={e => e.stopPropagation()}>
      <button type="button" onClick={() => download(item, 'png')}><DownloadOutlined /> PNG</button>
      <button type="button" onClick={() => download(item, 'svg')}><DownloadOutlined /> SVG</button>
    </div>
  </figure>
);

const AnalysisGallery: React.FC = () => {
  const [items, setItems] = useState<GalleryItem[]>([]);
  const [zoom, setZoom] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`${BASE}/gallery.json`)
      .then(r => r.json())
      .then(d => { if (alive) setItems((d.items || []) as GalleryItem[]); })
      .catch(() => { /* decorative — never block the wizard */ });
    return () => { alive = false; };
  }, []);

  const download = useCallback((item: GalleryItem, fmt: 'png' | 'svg') => {
    const name = `${item.id}.${fmt}`;
    const file = fmt === 'png' ? item.png : item.svg;
    if (file) { saveUrl(`${BASE}/${file}`, name); return; }
    if (fmt === 'svg' && item.png) {
      pngAsSvg(`${BASE}/${item.png}`, item.w || 1200, item.h || 800, name).catch(() => {});
    }
  }, []);

  // two rows, the second one travelling the other way
  const rows = useMemo(() => {
    const half = Math.ceil(items.length / 2);
    return [items.slice(0, half), items.slice(half)];
  }, [items]);

  const step = useCallback((delta: number) => {
    setZoom(cur => {
      if (cur == null || !items.length) return cur;
      return (cur + delta + items.length) % items.length;
    });
  }, [items.length]);

  // ← / → inside the viewer
  useEffect(() => {
    if (zoom == null) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') step(1);
      if (e.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom, step]);

  if (!items.length) return null;
  const current = zoom == null ? null : items[zoom];

  return (
    <section className="analysis-gallery" aria-label="Result figure gallery">
      <div className="analysis-gallery-head">
        <Text type="secondary" style={{ fontSize: 12 }}>
          {items.length} result figures from three real analyses — hovering pauses the flow; every figure downloads as PNG or SVG.
        </Text>
      </div>

      {rows.map((row, r) => (
        <div className="analysis-gallery-marquee" key={r}>
          <div className={`analysis-gallery-track${r === 1 ? ' reverse' : ''}`}>
            {/* the list is rendered twice so the translate never shows a seam */}
            {[...row, ...row].map((item, i) => (
              <GalleryCard
                key={`${item.id}-${i}`}
                item={item}
                download={download}
                onOpen={() => setZoom(items.findIndex(x => x.id === item.id))}
              />
            ))}
          </div>
        </div>
      ))}

      <Modal
        open={current != null}
        onCancel={() => setZoom(null)}
        footer={null}
        centered
        width="min(1500px, 96vw)"
        className="analysis-gallery-viewer-modal"
        styles={{ body: { padding: 0, background: '#0b1220' } }}
      >
        {current && (
          <div className="analysis-gallery-viewer">
            <img src={`${BASE}/${current.svg || current.png}`} alt={current.label || `${current.tabLabel} figure`} />
            <div className="analysis-gallery-viewer-bar">
              <Button size="small" type="text" icon={<LeftOutlined />} onClick={() => step(-1)} aria-label="Previous figure" />
              <Text style={{ color: 'rgba(255,255,255,0.72)', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                {(zoom ?? 0) + 1} / {items.length}
              </Text>
              <Button size="small" type="text" icon={<RightOutlined />} onClick={() => step(1)} aria-label="Next figure" />
              <span className="analysis-gallery-viewer-gap" />
              <Button size="small" ghost icon={<DownloadOutlined />} onClick={() => download(current, 'png')}>PNG</Button>
              <Button size="small" ghost icon={<DownloadOutlined />} onClick={() => download(current, 'svg')}>SVG</Button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
};

export default AnalysisGallery;
