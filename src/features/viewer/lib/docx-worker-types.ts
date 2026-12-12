// SPDX-License-Identifier: MIT
export interface DocxWorkerRequest {
  id: number;
  bytes: ArrayBuffer;
}

export type DocxWorkerResponse =
  | { id: number; ok: true; html: string }
  | { id: number; ok: false; error: string };
