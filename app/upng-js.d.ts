declare module "upng-js" {
  export interface DecodedPNG {
    width: number;
    height: number;
    depth: number;
    ctype: number;
    data: ArrayBuffer;
  }
  const UPNG: { decode(buffer: ArrayBuffer): DecodedPNG };
  export default UPNG;
}
