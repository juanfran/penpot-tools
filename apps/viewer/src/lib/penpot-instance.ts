/** Link that opens a file/page in the Penpot workspace of `baseUrl`. */
export function penpotWorkspaceUrl(
  baseUrl: string,
  { fileId, pageId, teamId }: { fileId: string; pageId: string; teamId?: string },
): string {
  const params = new URLSearchParams({ screen: 'workspace', 'file-id': fileId, 'page-id': pageId });
  if (teamId) params.set('team-id', teamId);
  return `${baseUrl}/?${params.toString()}`;
}
