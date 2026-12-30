import { describe, expect, it } from 'vitest';
import { penpotWorkspaceUrl } from './penpot-instance';

describe('penpotWorkspaceUrl', () => {
  it('builds a workspace link on the given instance', () => {
    expect(
      penpotWorkspaceUrl('https://penpot.example.com', { fileId: 'f', pageId: 'p', teamId: 't' }),
    ).toBe('https://penpot.example.com/?screen=workspace&file-id=f&page-id=p&team-id=t');
  });
});
