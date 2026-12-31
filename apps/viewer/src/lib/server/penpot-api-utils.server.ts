import { redirect } from '@tanstack/react-router';
import { createServerOnlyFn } from '@tanstack/react-start';
import transit from 'transit-js';
import { getPenpotBaseUrl } from '../auth';
import { extractTokenSetsFromTokensLib, type FileTokenSet } from './token-sets';

const reader = transit.reader('json');

interface RpcOptions {
  params?: Record<string, string | string[]>;
}

async function rpcResponse(
  token: string,
  command: string,
  options: RpcOptions | undefined,
  accept: string,
): Promise<Response> {
  const url = new URL(`${getPenpotBaseUrl()}/api/main/methods/${command}`);
  for (const [key, value] of Object.entries(options?.params ?? {})) {
    for (const v of Array.isArray(value) ? value : [value]) url.searchParams.append(key, v);
  }

  const response = await fetch(url, {
    headers: { Authorization: `Token ${token}`, Accept: accept },
  });

  if (response.status === 401) {
    throw redirect({ to: '/login' });
  }

  if (!response.ok) {
    throw new Error(`HTTP error ${response.status}`);
  }

  return response;
}

export async function rpc<T>(token: string, command: string, options?: RpcOptions): Promise<T> {
  const response = await rpcResponse(token, command, options, 'application/json');
  return (await response.json()) as T;
}

const rpcTransit = createServerOnlyFn(
  async (token: string, command: string, options?: RpcOptions): Promise<transit.TransitMap> => {
    const response = await rpcResponse(token, command, options, 'application/transit+json');
    return reader.read(await response.text()) as transit.TransitMap;
  },
);

/** Features sent with `get-file`. */
export const GET_FILE_FEATURES = [
  'fdata/path-data',
  'design-tokens/v1',
  'variants/v1',
  'layout/grid',
  'styles/v2',
  'fdata/objects-map',
  'components/v2',
  'fdata/shape-data-type',
];

export interface FileSummary {
  name: string;
  data: {
    pages: string[];
    pagesIndex: Record<string, { id: string; name: string }>;
  };
  tokenSets: FileTokenSet[];
}

export const getFileSummary = createServerOnlyFn(
  async (token: string, fileId: string): Promise<FileSummary> => {
    const result = await rpcTransit(token, 'get-file', {
      params: {
        id: fileId,
        features: GET_FILE_FEATURES,
      },
    });

    const fileData = result.get(transit.keyword('data'));
    const pages = fileData?.get<unknown[]>(transit.keyword('pages'));
    const pagesIndex = fileData?.get(transit.keyword('pages-index'));
    const tokensLib = fileData?.get(transit.keyword('tokens-lib'));
    let tokenSets: FileTokenSet[] = [];

    try {
      tokenSets = extractTokenSetsFromTokensLib(tokensLib);
    } catch (err) {
      console.warn('Could not read Penpot token sets', err);
    }

    return {
      name: result.get<string>(transit.keyword('name')) ?? '',
      data: {
        pages: pages?.map((p) => String(p)) ?? [],
        pagesIndex: pagesIndex
          ? Object.fromEntries(
              [...pagesIndex.keys()].map((key) => {
                const entry = pagesIndex.get(key);
                return [
                  String(key),
                  {
                    id: String(entry?.get<unknown>(transit.keyword('id')) ?? ''),
                    name: entry?.get<string>(transit.keyword('name')) ?? '',
                  },
                ];
              }),
            )
          : {},
      },
      tokenSets,
    };
  },
);
