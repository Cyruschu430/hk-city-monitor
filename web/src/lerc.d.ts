declare module "lerc" {
  interface LercStatistics {
    minValue: number;
    maxValue: number;
    noDataValue?: number;
  }
  interface LercDecodeResult {
    width: number;
    height: number;
    pixels: ArrayLike<number>[];
    statistics?: LercStatistics[];
  }
  const Lerc: {
    decode(input: ArrayBuffer | Uint8Array, options?: Record<string, unknown>): LercDecodeResult;
  };
  export default Lerc;
}
