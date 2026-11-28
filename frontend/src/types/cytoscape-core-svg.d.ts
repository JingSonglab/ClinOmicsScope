import cytoscape from 'cytoscape';
declare module 'cytoscape' {
  interface Core {
    svg(options?: { full?: boolean; bg?: string; scale?: number }): string;
  }
}
