declare module 'sql.js' {
  const init: (options?: { locateFile?: (file: string) => string }) => Promise<{ Database: new (bytes?: Uint8Array) => import('./d1').SqlDb }>;
  export default init;
}
