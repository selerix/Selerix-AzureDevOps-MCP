/**
 * Interface for getting a work item by ID
 */
export interface WorkItemByIdParams {
  id: number;
}

/**
 * Interface for searching work items
 */
export interface SearchWorkItemsParams {
  searchText: string;
  top?: number;
}

/**
 * Interface for recently updated work items
 */
export interface RecentWorkItemsParams {
  top?: number;
  skip?: number;
}

/**
 * Interface for work items assigned to current user
 */
export interface MyWorkItemsParams {
  state?: string;
  top?: number;
}

/**
 * Interface for creating a work item
 */
export interface CreateWorkItemParams {
  workItemType: string;
  title: string;
  description?: string;
  assignedTo?: string;
  state?: string;
  areaPath?: string;
  iterationPath?: string;
  additionalFields?: Record<string, any>;
}

/**
 * Interface for updating a work item
 */
export interface UpdateWorkItemParams {
  id: number;
  fields: Record<string, any>;
}

/**
 * Interface for adding tags to, or removing tags from, a work item
 */
export interface WorkItemTagsParams {
  id: number;
  tags: string[];
}

/**
 * The tags of a work item after addWorkItemTags/removeWorkItemTags
 */
export interface WorkItemTagsResult {
  workItemId: number;
  /** All tags now on the work item. */
  tags: string[];
  /** The tags this call added or removed; empty when nothing had to be written. */
  changed: string[];
  rev?: number;
}

/**
 * Interface for adding a comment to a work item
 */
export interface AddWorkItemCommentParams {
  id: number;
  text: string;
}

/**
 * Interface for reading the comments (Discussion tab) on a work item
 */
export interface GetWorkItemCommentsParams {
  id: number;
  top?: number;
  order?: 'asc' | 'desc';
  continuationToken?: string;
}

/**
 * Interface for editing an existing comment on a work item
 */
export interface UpdateWorkItemCommentParams {
  id: number;
  commentId: number;
  text: string;
}

/**
 * Interface for deleting a comment on a work item
 */
export interface DeleteWorkItemCommentParams {
  id: number;
  commentId: number;
}

/**
 * Interface for updating a work item state
 */
export interface UpdateWorkItemStateParams {
  id: number;
  state: string;
  comment?: string;
}

/**
 * Interface for assigning a work item
 */
export interface AssignWorkItemParams {
  id: number;
  assignedTo: string;
}

/**
 * Interface for creating a link between work items
 */
export interface CreateLinkParams {
  sourceId: number;
  targetId: number;
  linkType: string;
  comment?: string;
}

/**
 * Interface for bulk operations on work items
 */
export interface BulkWorkItemParams {
  workItems: Array<CreateWorkItemParams | UpdateWorkItemParams>;
}

/**
 * Interface for uploading a file to Azure DevOps as an attachment.
 *
 * Provide exactly one content source:
 * - `filePath`: preferred whenever the file already exists on disk on the same machine as this
 *   MCP server. The server streams it directly — the bytes never have to pass through the
 *   caller's context, unlike `base64Content`, which the caller has to read and then re-generate
 *   verbatim as a tool argument (expensive in tokens, and can hit output-size limits on larger
 *   files).
 * - `base64Content`: only for content that doesn't exist as a file (e.g. generated in-memory).
 *   Requires `fileName` since there's no path to derive it from.
 */
export interface UploadAttachmentParams {
  fileName?: string;
  base64Content?: string;
  filePath?: string;
}

/**
 * Interface for uploading a file and linking it to a work item
 */
export interface AddWorkItemAttachmentParams extends UploadAttachmentParams {
  id: number;
  comment?: string;
}

/**
 * Interface for a single attachment linked to a work item
 */
export interface WorkItemAttachmentInfo {
  id?: string;
  url?: string;
  name?: string;
  comment?: string;
  resourceSize?: number;
}

/**
 * Interface for removing an attachment from a work item.
 *
 * - `id`: the work item the attachment is linked to.
 * - `attachmentId`: the attachment GUID returned by listWorkItemAttachments. A file name is not
 *   accepted: the same name can be attached more than once, and the wrong copy must not go.
 */
export interface DeleteWorkItemAttachmentParams {
  id: number;
  attachmentId: string;
}

/**
 * Interface for the result of removing an attachment from a work item.
 */
export interface DeletedWorkItemAttachment {
  workItemId: number;
  /** The attachment link that was removed */
  removed: WorkItemAttachmentInfo;
  /** The work item's revision after the removal */
  rev?: number;
}

/**
 * Interface for downloading an attachment's actual content, as opposed to just its metadata
 * (listWorkItemAttachments). `id` is the attachment GUID returned by listWorkItemAttachments.
 *
 * - `savePath`: write the content directly to this path on disk (same machine as this MCP
 *   server) instead of returning it inline. Use this for anything beyond a trivial size.
 * - If `savePath` is omitted, content is returned inline as `base64Content`, but rejected
 *   outright above the same 1 KB decoded limit as uploads (see MAX_BASE64_ATTACHMENT_BYTES) -
 *   returning larger content inline would have to be regenerated token-by-token in the response.
 */
export interface GetWorkItemAttachmentParams {
  id: string;
  fileName?: string;
  savePath?: string;
}

/**
 * Interface for the result of downloading an attachment's content.
 */
export interface WorkItemAttachmentContent {
  fileName?: string;
  savePath?: string;
  base64Content?: string;
  size: number;
}