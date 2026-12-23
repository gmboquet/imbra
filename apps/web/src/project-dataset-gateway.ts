import { canonicalJsonValue } from "@imbra/client-contracts";
import { sha256 } from "./artifact-transfer.js";
import type { WorkspaceGateway } from "./workspace-gateway.js";
import type { DatasetAction, DatasetDetail, DatasetEvent, DatasetMutation, DatasetPage, DatasetRecordKind, DatasetSubmissionReceipt, ProjectDatasetTransport } from "./project-datasets.js";

export type DatasetDecoder = <T>(value: unknown, definition: string) => T;
export function datasetSubmissionBody(body: Record<string, unknown>) {
  const { schema_version: _schema, extensions: _extensions, collection: _collection, request: _request, ...args } = body;
  return args;
}
/** This UI submits only exact integers. Floating metadata needs the canonical protocol encoder. */
export async function datasetRequestDigest(account: string, project: string, collection: string, action: DatasetAction, body: Record<string, unknown>) {
  const encoder = new TextEncoder();
  const keyOrder = (a: string, b: string) => {
    const left = encoder.encode(a), right = encoder.encode(b);
    for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i]! - right[i]!;
    return left.length - right.length;
  };
  const encode = (value: unknown): string => {
    if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("This dataset request contains numeric metadata that the current client cannot preserve exactly.");
    if (Array.isArray(value)) return `[${value.map(encode).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.keys(value).sort(keyOrder).map(key => `${JSON.stringify(key)}:${encode((value as Record<string, unknown>)[key])}`).join(",")}}`;
    return JSON.stringify(value);
  };
  return sha256(encoder.encode(encode(canonicalJsonValue({ account, project, collection, action, request: body["request"], body: datasetSubmissionBody(body) }))));
}
/** Pins and decoder are supplied by the canonical contract package; no unchecked JSON enters the view. */
export function createProjectDatasetTransport(gateway: WorkspaceGateway, decode: DatasetDecoder): ProjectDatasetTransport {
  const libraryItems = gateway.libraryItems.bind(gateway);
  const path = (project: string, suffix = "") => `v1/projects/${encodeURIComponent(project)}/datasets${suffix}`;
  const collectionPath = (project: string, collection: string) => path(project, `/${encodeURIComponent(collection)}`);
  return {
    prepareDatasetRequest: (action, body) => decode(body, `dataset_${action}_request`),
    datasetList: (project, after = 0) => gateway.serviceRequest(path(project, `?after=${after}&limit=50`), value => decode<DatasetPage<DatasetDetail>>(value, "dataset_list")),
    datasetRead: (project, collection) => gateway.serviceRequest(collectionPath(project, collection), value => decode<DatasetDetail>(value, "dataset_detail")),
    datasetRecords: (project, collection, kind, after = 0) => gateway.serviceRequest(`${collectionPath(project, collection)}/records?kind=${kind}&after=${after}&limit=50`, value => decode<DatasetPage<unknown>>(value, "dataset_records_page")),
    datasetEvents: (project, collection, after = 0) => gateway.serviceRequest(`${collectionPath(project, collection)}/events?after=${after}&limit=50`, value => decode<DatasetPage<DatasetEvent>>(value, "dataset_events_page")),
    datasetMutate: (project, collection, action, body) => {
      const request = decode({ schema_version: "1.0.0", extensions: {}, collection, action, request: body["request"], body: datasetSubmissionBody(body) }, "dataset_submission_request");
      return gateway.serviceRequest(`${collectionPath(project, collection)}/submit`, value => decode<DatasetSubmissionReceipt>(value, "dataset_submission_receipt"), request);
    },
    libraryItems,
  };
}
