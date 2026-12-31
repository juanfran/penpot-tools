export type AssetDownloadMode = 'original' | 'optimized';

export type ImageOutputFormat = 'image/jpeg' | 'image/png' | 'image/webp';

export interface AssetDownloadResult {
  filename: string;
  mimeType: string;
  base64: string;
}
