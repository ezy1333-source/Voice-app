// Data kept by the server. Every record belongs to the single owner of this
// deployment (Voice Inbox is a one-person app) and carries a workspace so
// personal, family and work items never mix.

import type { Repeat } from './recurrence.js';
export type { Repeat } from './recurrence.js';

export type Workspace = 'personal' | 'family' | 'work';
export type Kind = 'task' | 'note' | 'draft';
export type Status = 'open' | 'done' | 'deleted';

export type Review = {
  reason: string; // plain words shown to the owner, e.g. "No date was said"
  fields: string[]; // which fields are uncertain: due, remindAt, who, recipient
};

export type DraftInfo = {
  toName: string;
  toEmail?: string;
  candidates?: { name: string; email: string }[];
  subject: string;
  body: string;
  gmailDraftId?: string;
  gmailMessageId?: string;
  /**
   * Set just before asking Gmail to create the draft: the Message-ID header the
   * server generated for it. If the reply from Gmail is lost, a retry looks for
   * this Message-ID in Gmail drafts before creating another one.
   */
  creatingMessageId?: string;
};

export type Item = {
  id: string; // made on the phone (or by the server for AI-created items)
  kind: Kind;
  text: string;
  status: Status;
  workspace: Workspace;
  who?: string;
  project?: string;
  due?: string; // YYYY-MM-DD in the owner's time zone
  remindAt?: string; // UTC ISO instant
  remindTz?: string; // IANA zone the reminder was set in
  repeat?: Repeat; // tasks only: finishing one creates the next
  review?: Review;
  draft?: DraftInfo;
  source: 'voice' | 'manual';
  captureId?: string;
  createdAt: string;
  updatedAt: string;
  doneAt?: string;
  version: number;
  seq: number; // server change counter, used by sync
};

// One recorded change, used for the audit trail and for undo.
export type Change = {
  id: string; // the op id from the phone, or a server id
  changeSetId: string;
  itemId: string;
  action: 'create' | 'update' | 'delete' | 'undo';
  before: Item | null;
  after: Item | null;
  actor: 'owner' | 'ai' | 'server';
  deviceId?: string;
  at: string;
};

export type ChangeSet = {
  id: string;
  label: string; // "Moved 4 tasks to tomorrow"
  itemIds: string[];
  at: string;
  undone?: boolean;
};

// A bulk change the AI proposed that waits for the owner's OK.
export type PendingChangeSet = {
  id: string;
  label: string;
  ops: { itemId: string; changes: Partial<Item> }[];
  createdAt: string;
  expiresAt: string;
};

export type Device = {
  id: string;
  name: string;
  accessHash: string;
  accessExpires: string;
  refreshHash: string;
  refreshExpires: string;
  pushToken?: string;
  createdAt: string;
  lastSeen: string;
  revoked: boolean;
  /** Version stamp filled in when the device is read; never stored. Writes only succeed if it still matches. */
  etag?: string;
};

export type Capture = {
  id: string; // captureId from the phone, makes /capture idempotent
  createdItemIds: string[];
  updatedItemIds: string[];
  pendingChangeSetId?: string;
  message: string;
  at: string;
};

export type Usage = {
  id: string; // "2026-12"
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  calls: number;
  pausedNotified?: boolean;
};

export type AuditEvent = {
  id: string;
  type: 'signin' | 'device_revoked' | 'draft_created' | 'export' | 'account_deleted' | 'ai_change' | 'spending_paused' | 'google_expired' | 'restored' | 'gmail_turned_off';
  detail: Record<string, string | number | boolean>;
  at: string;
};

// Short-lived records for the Google sign-in hand-off.
export type LinkRecord = {
  id: string; // hash of the state or of the one-time link code
  kind: 'state' | 'code';
  appNonce: string;
  expiresAt: string;
  used: boolean;
};
