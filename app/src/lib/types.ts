// Mirrors the server's records (server/src/shared/types.ts).
import type { Repeat } from './recurrence';
export type { Repeat };

export type Workspace = 'personal' | 'family' | 'work';
export type Kind = 'task' | 'note' | 'draft';
export type Status = 'open' | 'done' | 'deleted';

export type Item = {
  id: string;
  kind: Kind;
  text: string;
  status: Status;
  workspace: Workspace;
  who?: string;
  project?: string;
  due?: string;
  remindAt?: string;
  remindTz?: string;
  repeat?: Repeat;
  review?: { reason: string; fields: string[] };
  draft?: {
    toName: string;
    toEmail?: string;
    candidates?: { name: string; email: string }[];
    subject: string;
    body: string;
    gmailDraftId?: string;
    gmailMessageId?: string;
  };
  source: 'voice' | 'manual';
  createdAt: string;
  updatedAt: string;
  doneAt?: string;
  version: number;
  seq: number;
  /** Set on the phone while a change hasn't reached the server yet. */
  pending?: boolean;
};

export type EditableFields = {
  kind?: Kind;
  text?: string;
  status?: Status;
  workspace?: Workspace;
  who?: string | null;
  project?: string | null;
  due?: string | null;
  remindAt?: string | null;
  remindTz?: string | null;
  repeat?: Repeat | null;
  review?: null;
  draft?: { toName?: string; toEmail?: string | null; subject?: string; body?: string };
};

export type Op = { opId: string; changeSetId: string; type: 'create' | 'update' | 'delete'; itemId: string; fields?: EditableFields };

export type OutboxEntry =
  | { id: string; kind: 'capture'; body: { captureId: string; text: string; timeZone: string; lang?: string }; createdAt: string; attempts: number; lastError?: string }
  | { id: string; kind: 'op'; body: Op; createdAt: string; attempts: number; lastError?: string };
