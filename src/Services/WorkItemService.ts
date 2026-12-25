import * as azdev from 'azure-devops-node-api';
import * as fs from 'fs';
import * as path from 'path';
import { Readable } from 'stream';
import { WorkItemTrackingApi } from 'azure-devops-node-api/WorkItemTrackingApi';
import {
  JsonPatchOperation,
  Operation
} from 'azure-devops-node-api/interfaces/common/VSSInterfaces';
import {
  AttachmentReference,
  Comment,
  CommentList,
  CommentSortOrder,
  WorkItemExpand
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces';
import { AzureDevOpsConfig } from '../Interfaces/AzureDevOps';
import { AzureDevOpsService } from './AzureDevOpsService';
import { downloadStreamToFile } from '../utils/downloadStreamToFile';
import {
  WorkItemByIdParams,
  SearchWorkItemsParams,
  RecentWorkItemsParams,
  MyWorkItemsParams,
  CreateWorkItemParams,
  UpdateWorkItemParams,
  AddWorkItemCommentParams,
  GetWorkItemCommentsParams,
  UpdateWorkItemCommentParams,
  DeleteWorkItemCommentParams,
  UpdateWorkItemStateParams,
  AssignWorkItemParams,
  CreateLinkParams,
  BulkWorkItemParams,
  UploadAttachmentParams,
  AddWorkItemAttachmentParams,
  WorkItemAttachmentInfo,
  GetWorkItemAttachmentParams,
  WorkItemAttachmentContent,
  DeleteWorkItemAttachmentParams,
  DeletedWorkItemAttachment,
  WorkItemTagsParams,
  WorkItemTagsResult
} from '../Interfaces/WorkItems';

// Above this decoded size, base64Content is rejected outright rather than accepted: inlining
// content that large requires the caller to generate it token-by-token as a tool argument,
// which can take many minutes (or exceed output-size limits) well before this service ever
// sees the call. filePath has no such ceiling since the server streams the file itself. Kept
// deliberately tiny (1 KB) so that essentially anything worth uploading - including small
// images - is forced through filePath rather than being inlined.
const MAX_BASE64_ATTACHMENT_BYTES = 1 * 1024; // 1 KB decoded

// How many times removing an attachment is tried when the work item keeps changing underneath it.
const MAX_ATTACHMENT_REMOVE_ATTEMPTS = 3;

// How many times a tag change is tried when the work item keeps changing underneath it.
const MAX_TAG_UPDATE_ATTEMPTS = 3;

/** Trimmed, non-blank tags without case-insensitive duplicates. Throws on input that is not a tag. */
function normalizeTags(tags: string[]): string[] {
  const unique = new Map<string, string>();
  for (const raw of tags || []) {
    const tag = raw.trim();
    if (/[;,]/.test(tag)) {
      throw new Error(`Invalid tag "${tag}": a tag cannot contain ";" or ",". Pass each tag as its own item.`);
    }
    if (tag && !unique.has(tag.toLowerCase())) {
      unique.set(tag.toLowerCase(), tag);
    }
  }
  if (unique.size === 0) {
    throw new Error('At least one non-blank tag is required.');
  }
  return Array.from(unique.values());
}

/** The attachment GUID in an attachment URL (lower case), or undefined when the URL has none. */
function attachmentGuid(url: string | undefined): string | undefined {
  const match = url ? url.match(/\/attachments\/([^/?]+)/i) : null;
  return match ? match[1].toLowerCase() : undefined;
}

/** Whether an update was rejected because the work item changed since it was read (failed revision test). */
function isRevisionConflict(error: unknown): boolean {
  const e = error as { statusCode?: number; message?: string };
  return (
    e?.statusCode === 409 ||
    e?.statusCode === 412 ||
    /TF26071|changed by someone else|test operation|revision number does not match|precondition|conflict/i.test(e?.message ?? '')
  );
}

export class WorkItemService extends AzureDevOpsService {
  constructor(config: AzureDevOpsConfig) {
    super(config);
  }

  /**
   * Query work items using WIQL
   */
  public async listWorkItems(wiqlQuery: string): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      
      // Execute the WIQL query
      const queryResult = await witApi.queryByWiql({
        query: wiqlQuery
      }, {
        project: this.config.project
      });
      
      return queryResult;
    } catch (error) {
      console.error('Error listing work items:', error);
      throw error;
    }
  }

  /**
   * Get a work item by ID
   */
  public async getWorkItemById(params: WorkItemByIdParams): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      const workItem = await witApi.getWorkItem(params.id, undefined, undefined, undefined, this.config.project);
      return workItem;
    } catch (error) {
      console.error(`Error getting work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Search work items using text
   */
  public async searchWorkItems(params: SearchWorkItemsParams): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      const query = `SELECT [System.Id], [System.Title], [System.State], [System.CreatedDate] 
                    FROM WorkItems 
                    WHERE [System.TeamProject] = @project 
                    AND (
                      [System.Title] CONTAINS '${params.searchText}'
                      OR [System.Description] CONTAINS '${params.searchText}'
                    )
                    ORDER BY [System.CreatedDate] DESC`;
      
      const queryResult = await witApi.queryByWiql({
        query
      }, {
        project: this.config.project
      });
      
      return queryResult;
    } catch (error) {
      console.error('Error searching work items:', error);
      throw error;
    }
  }

  /**
   * Get recently updated work items
   */
  public async getRecentWorkItems(params: RecentWorkItemsParams): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      const query = `SELECT [System.Id], [System.Title], [System.State], [System.ChangedDate] 
                    FROM WorkItems 
                    WHERE [System.TeamProject] = @project 
                    ORDER BY [System.ChangedDate] DESC`;
      
      const queryResult = await witApi.queryByWiql({
        query
      }, {
        project: this.config.project
      });
      
      const top = params.top || 10;
      const skip = params.skip || 0;
      
      if (queryResult.workItems) {
        queryResult.workItems = queryResult.workItems.slice(skip, skip + top);
      }
      
      return queryResult;
    } catch (error) {
      console.error('Error getting recent work items:', error);
      throw error;
    }
  }

  /**
   * Get work items assigned to current user
   */
  public async getMyWorkItems(params: MyWorkItemsParams): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      let stateCondition = '';
      if (params.state) {
        stateCondition = `AND [System.State] = '${params.state}'`;
      }
      
      const query = `SELECT [System.Id], [System.Title], [System.State], [System.CreatedDate] 
                    FROM WorkItems 
                    WHERE [System.TeamProject] = @project 
                    AND [System.AssignedTo] = @me
                    ${stateCondition}
                    ORDER BY [System.CreatedDate] DESC`;
      
      const queryResult = await witApi.queryByWiql({
        query
      }, {
        project: this.config.project
      });
      
      const top = params.top || 100;
      
      if (queryResult.workItems) {
        queryResult.workItems = queryResult.workItems.slice(0, top);
      }
      
      return queryResult;
    } catch (error) {
      console.error('Error getting my work items:', error);
      throw error;
    }
  }

  /**
   * Create a work item
   */
  public async createWorkItem(params: CreateWorkItemParams): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      
      const patchDocument: JsonPatchOperation[] = [];
      
      // Add title
      patchDocument.push({
        op: Operation.Add,
        path: "/fields/System.Title",
        value: params.title
      });
      
      // Add description if provided
      if (params.description) {
        patchDocument.push({
          op: Operation.Add,
          path: "/fields/System.Description",
          value: params.description
        });
      }
      
      // Add assigned to if provided
      if (params.assignedTo) {
        patchDocument.push({
          op: Operation.Add,
          path: "/fields/System.AssignedTo",
          value: params.assignedTo
        });
      }
      
      // Add state if provided
      if (params.state) {
        patchDocument.push({
          op: Operation.Add,
          path: "/fields/System.State",
          value: params.state
        });
      }
      
      // Add area path if provided
      if (params.areaPath) {
        patchDocument.push({
          op: Operation.Add,
          path: "/fields/System.AreaPath",
          value: params.areaPath
        });
      }
      
      // Add iteration path if provided
      if (params.iterationPath) {
        patchDocument.push({
          op: Operation.Add,
          path: "/fields/System.IterationPath",
          value: params.iterationPath
        });
      }
      
      // Add additional fields if provided
      if (params.additionalFields) {
        for (const [key, value] of Object.entries(params.additionalFields)) {
          patchDocument.push({
            op: Operation.Add,
            path: `/fields/${key}`,
            value: value
          });
        }
      }
      
      const workItem = await witApi.createWorkItem(
        undefined,
        patchDocument,
        this.config.project,
        params.workItemType
      );
      
      return workItem;
    } catch (error) {
      console.error('Error creating work item:', error);
      throw error;
    }
  }

  /**
   * Update a work item
   */
  public async updateWorkItem(params: UpdateWorkItemParams): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      
      const patchDocument: JsonPatchOperation[] = [];
      
      // Add fields from the params
      for (const [key, value] of Object.entries(params.fields)) {
        patchDocument.push({
          op: Operation.Add,
          path: `/fields/${key}`,
          value: value
        });
      }
      
      const workItem = await witApi.updateWorkItem(
        undefined,
        patchDocument,
        params.id,
        this.config.project
      );
      
      return workItem;
    } catch (error) {
      console.error(`Error updating work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Add tags to a work item, keeping the ones it already has
   */
  public async addWorkItemTags(params: WorkItemTagsParams): Promise<WorkItemTagsResult> {
    return this.changeWorkItemTags(params, (current, requested) => {
      const present = new Set(current.map(tag => tag.toLowerCase()));
      const changed = requested.filter(tag => !present.has(tag.toLowerCase()));
      return { tags: [...current, ...changed], changed };
    });
  }

  /**
   * Remove tags from a work item, keeping the others
   */
  public async removeWorkItemTags(params: WorkItemTagsParams): Promise<WorkItemTagsResult> {
    return this.changeWorkItemTags(params, (current, requested) => {
      const unwanted = new Set(requested.map(tag => tag.toLowerCase()));
      return {
        tags: current.filter(tag => !unwanted.has(tag.toLowerCase())),
        changed: current.filter(tag => unwanted.has(tag.toLowerCase()))
      };
    });
  }

  /**
   * Read the tags, apply a change and write the whole list back.
   *
   * The write is guarded by a JSON Patch test of the revision that was read, so an edit made in
   * between is never overwritten: the patch is rejected and the change is applied to a new read.
   */
  private async changeWorkItemTags(
    params: WorkItemTagsParams,
    change: (current: string[], requested: string[]) => { tags: string[]; changed: string[] }
  ): Promise<WorkItemTagsResult> {
    try {
      const requested = normalizeTags(params.tags);
      const witApi = await this.getWorkItemTrackingApi();

      for (let attempt = 1; ; attempt++) {
        const workItem = await witApi.getWorkItem(
          params.id,
          undefined,
          undefined,
          undefined,
          this.config.project
        );
        const field: string | undefined = workItem.fields?.['System.Tags'];
        const current = (field || '').split(';').map(tag => tag.trim()).filter(Boolean);
        const { tags, changed } = change(current, requested);
        if (changed.length === 0) {
          return { workItemId: params.id, tags, changed, rev: workItem.rev };
        }

        const path = '/fields/System.Tags';
        const write: JsonPatchOperation = tags.length === 0
          ? { op: Operation.Remove, path }
          : { op: field ? Operation.Replace : Operation.Add, path, value: tags.join('; ') };

        try {
          const updated = await witApi.updateWorkItem(
            undefined,
            [{ op: Operation.Test, path: '/rev', value: workItem.rev }, write],
            params.id,
            this.config.project
          );
          return { workItemId: params.id, tags, changed, rev: updated?.rev };
        } catch (error) {
          if (!isRevisionConflict(error)) {
            throw error;
          }
          if (attempt >= MAX_TAG_UPDATE_ATTEMPTS) {
            throw new Error(
              `Work item ${params.id} kept changing while its tags were being updated ` +
              `(${attempt} attempts), so nothing was changed. Try again.`
            );
          }
        }
      }
    } catch (error) {
      console.error(`Error changing tags of work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Add a comment to a work item
   */
  public async addWorkItemComment(params: AddWorkItemCommentParams): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      
      const comment = await witApi.addComment({
        text: params.text
      }, this.config.project, params.id);
      
      return comment;
    } catch (error) {
      console.error(`Error adding comment to work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Get the comments (Discussion tab) on a work item
   */
  public async getWorkItemComments(params: GetWorkItemCommentsParams): Promise<CommentList> {
    try {
      const witApi = await this.getWorkItemTrackingApi();

      const order = params.order === 'desc' ? CommentSortOrder.Desc : CommentSortOrder.Asc;

      const comments = await witApi.getComments(
        this.config.project,
        params.id,
        params.top,
        params.continuationToken,
        false,
        undefined,
        order
      );

      return comments;
    } catch (error) {
      console.error(`Error getting comments for work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Edit the text of an existing comment on a work item
   */
  public async updateWorkItemComment(params: UpdateWorkItemCommentParams): Promise<Comment> {
    try {
      const witApi = await this.getWorkItemTrackingApi();

      const comment = await witApi.updateComment(
        { text: params.text },
        this.config.project,
        params.id,
        params.commentId
      );

      return comment;
    } catch (error) {
      console.error(`Error updating comment ${params.commentId} on work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Delete a comment from a work item
   */
  public async deleteWorkItemComment(params: DeleteWorkItemCommentParams): Promise<void> {
    try {
      const witApi = await this.getWorkItemTrackingApi();

      await witApi.deleteComment(this.config.project, params.id, params.commentId);
    } catch (error) {
      console.error(`Error deleting comment ${params.commentId} on work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Update work item state
   */
  public async updateWorkItemState(params: UpdateWorkItemStateParams): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      
      const patchDocument: JsonPatchOperation[] = [
        {
          op: Operation.Add,
          path: "/fields/System.State",
          value: params.state
        }
      ];
      
      // Add comment if provided
      if (params.comment) {
        patchDocument.push({
          op: Operation.Add,
          path: "/fields/System.History",
          value: params.comment
        });
      }
      
      const workItem = await witApi.updateWorkItem(
        undefined,
        patchDocument,
        params.id,
        this.config.project
      );
      
      return workItem;
    } catch (error) {
      console.error(`Error updating state for work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Assign work item to a user
   */
  public async assignWorkItem(params: AssignWorkItemParams): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      
      const patchDocument: JsonPatchOperation[] = [
        {
          op: Operation.Add,
          path: "/fields/System.AssignedTo",
          value: params.assignedTo
        }
      ];
      
      const workItem = await witApi.updateWorkItem(
        undefined,
        patchDocument,
        params.id,
        this.config.project
      );
      
      return workItem;
    } catch (error) {
      console.error(`Error assigning work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Create a link between work items
   */
  public async createLink(params: CreateLinkParams): Promise<any> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      
      const patchDocument: JsonPatchOperation[] = [
        {
          op: Operation.Add,
          path: "/relations/-",
          value: {
            rel: params.linkType,
            url: `${this.config.orgUrl}/_apis/wit/workItems/${params.targetId}`,
            attributes: {
              comment: params.comment || ""
            }
          }
        }
      ];
      
      const workItem = await witApi.updateWorkItem(
        undefined,
        patchDocument,
        params.sourceId,
        this.config.project
      );
      
      return workItem;
    } catch (error) {
      console.error(`Error creating link between work items:`, error);
      throw error;
    }
  }

  /**
   * Resolve an UploadAttachmentParams into an actual content stream + file name, enforcing that
   * exactly one content source (filePath or base64Content) was provided.
   */
  private resolveAttachmentContent(params: UploadAttachmentParams): {
    contentStream: Readable;
    fileName: string;
  } {
    if (params.filePath && params.base64Content) {
      throw new Error('Provide either filePath or base64Content, not both.');
    }

    if (params.filePath) {
      // fs.createReadStream doesn't throw synchronously for a missing/unreadable file, and
      // existsSync is only a best-effort early check (TOCTOU, EISDIR, EACCES all still slip
      // through) - the caller must also listen for a stream 'error' event rather than relying
      // on this alone.
      if (!fs.existsSync(params.filePath)) {
        throw new Error(`File not found: ${params.filePath}`);
      }
      return {
        contentStream: fs.createReadStream(params.filePath),
        fileName: params.fileName || path.basename(params.filePath)
      };
    }

    if (params.base64Content) {
      if (!params.fileName) {
        throw new Error('fileName is required when uploading via base64Content.');
      }

      const paddingLength = params.base64Content.length - params.base64Content.replace(/=+$/, '').length;
      const approxDecodedBytes = Math.floor((params.base64Content.length * 3) / 4) - paddingLength;
      if (approxDecodedBytes > MAX_BASE64_ATTACHMENT_BYTES) {
        throw new Error(
          `base64Content is too large (~${Math.round(approxDecodedBytes / 1024)} KB decoded, ` +
          `limit is ${MAX_BASE64_ATTACHMENT_BYTES / 1024} KB). Use filePath instead - the file ` +
          `must already exist on disk for this to be worth uploading at all, and filePath ` +
          `streams it directly instead of requiring it to be generated as a tool argument.`
        );
      }

      return {
        contentStream: Readable.from([Buffer.from(params.base64Content, 'base64')]),
        fileName: params.fileName
      };
    }

    throw new Error('Either filePath or base64Content must be provided.');
  }

  /**
   * Upload a file to Azure DevOps as an attachment.
   *
   * Uses the same authenticated `azure-devops-node-api` connection as every other method on
   * this service (PAT / NTLM / Basic / Entra, on-premises or cloud) instead of a hand-rolled
   * HTTP call, so it works in exactly the situations where a standalone REST call with a raw
   * PAT does not (e.g. AZURE_DEVOPS_AUTH_TYPE=entra, where there is no static PAT to reuse).
   *
   * Prefer `filePath` over `base64Content` when the file is already on disk: the server streams
   * it directly, so the bytes never have to be read into and regenerated from the caller's
   * context (base64Content requires exactly that, which is both token-expensive and can hit
   * output-size limits on larger files).
   *
   * Returns an AttachmentReference `{ id, url }` — the `url` is what callers embed inline in a
   * rich-text field (e.g. `<img src="{url}">` in System.Description) via updateWorkItem/
   * addWorkItemComment, or link as a formal attachment via addWorkItemAttachment below.
   */
  public async uploadAttachment(params: UploadAttachmentParams): Promise<AttachmentReference> {
    let contentStream: Readable | undefined;
    try {
      const witApi = await this.getWorkItemTrackingApi();

      // typed-rest-client's NTLM handler sends every request anonymously first, and on the
      // resulting 401 challenge re-pipes the *same* (already-drained) stream into the
      // follow-up request - it silently uploads an empty attachment instead of failing. There
      // is no fix short of buffering the whole file and re-streaming per attempt, so refuse
      // outright rather than risk a "successful" upload that isn't actually there.
      if (this.config.auth?.type === 'ntlm') {
        throw new Error(
          'uploadAttachment is not supported with NTLM authentication: the NTLM handshake ' +
          'resends the request after an initial 401 challenge using the same file stream, ' +
          'which produces a silently empty attachment on Azure DevOps rather than an error.'
        );
      }

      const resolved = this.resolveAttachmentContent(params);
      contentStream = resolved.contentStream;
      const fileName = resolved.fileName;

      const streamError = new Promise<never>((_, reject) => {
        contentStream!.once('error', reject);
      });

      const attachment = await Promise.race([
        witApi.createAttachment(
          undefined,
          contentStream,
          fileName,
          undefined,
          this.config.project
        ),
        streamError
      ]);

      return attachment;
    } catch (error) {
      console.error(`Error uploading attachment ${params.fileName || params.filePath}:`, error);
      contentStream?.destroy();
      throw error;
    }
  }

  /**
   * Upload a file and link it to a work item as a formal attachment (AttachedFile relation).
   */
  public async addWorkItemAttachment(params: AddWorkItemAttachmentParams): Promise<{ attachment: AttachmentReference; workItem: unknown }> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      const attachment = await this.uploadAttachment(params);

      const patchDocument: JsonPatchOperation[] = [
        {
          op: Operation.Add,
          path: "/relations/-",
          value: {
            rel: "AttachedFile",
            url: attachment.url,
            attributes: {
              comment: params.comment || ""
            }
          }
        }
      ];

      const workItem = await witApi.updateWorkItem(
        undefined,
        patchDocument,
        params.id,
        this.config.project
      );

      return { attachment, workItem };
    } catch (error) {
      console.error(`Error attaching ${params.fileName || params.filePath} to work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * List attachments linked to a work item.
   *
   * Attachments aren't a separate ADO resource collection — they only surface as
   * `AttachedFile` relations on the work item itself, which requires fetching the work item
   * with relations expanded (not returned by default).
   */
  public async listWorkItemAttachments(params: WorkItemByIdParams): Promise<WorkItemAttachmentInfo[]> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      const workItem = await witApi.getWorkItem(
        params.id,
        undefined,
        undefined,
        WorkItemExpand.Relations,
        this.config.project
      );

      const relations = workItem.relations || [];

      return relations
        .filter(relation => relation.rel === 'AttachedFile')
        .map(relation => {
          const url = relation.url;
          const idMatch = url ? url.match(/\/attachments\/([^/?]+)/i) : null;

          return {
            id: idMatch ? idMatch[1] : undefined,
            url,
            name: relation.attributes?.name,
            comment: relation.attributes?.comment,
            resourceSize: relation.attributes?.resourceSize
          };
        });
    } catch (error) {
      console.error(`Error listing attachments for work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Remove an attachment from a work item, given the attachment GUID from listWorkItemAttachments.
   *
   * This removes the `AttachedFile` relation. Azure DevOps has no API to delete the uploaded file
   * itself: once nothing links to it, it is no longer reachable from the work item.
   *
   * The relation is found by its position in a fresh read of the work item, and the removal is
   * guarded by a JSON Patch test of the revision that read saw. If the work item changed in
   * between, the patch is rejected (so a shifted position can never remove a different relation)
   * and the lookup is repeated on a new read.
   */
  public async deleteWorkItemAttachment(params: DeleteWorkItemAttachmentParams): Promise<DeletedWorkItemAttachment> {
    try {
      const attachmentId = (params.attachmentId || '').trim().toLowerCase();
      if (!attachmentId) {
        throw new Error('attachmentId is required. Get it from listWorkItemAttachments.');
      }
      const witApi = await this.getWorkItemTrackingApi();

      for (let attempt = 1; ; attempt++) {
        const workItem = await witApi.getWorkItem(
          params.id,
          undefined,
          undefined,
          WorkItemExpand.Relations,
          this.config.project
        );
        const relations = workItem.relations || [];
        const index = relations.findIndex(
          relation => relation.rel === 'AttachedFile' && attachmentGuid(relation.url) === attachmentId
        );
        if (index < 0) {
          throw new Error(
            `Work item ${params.id} has no attachment with id ${params.attachmentId}. ` +
            'Use listWorkItemAttachments to see its attachments.'
          );
        }
        const relation = relations[index];

        try {
          const updated = await witApi.updateWorkItem(
            undefined,
            [
              { op: Operation.Test, path: '/rev', value: workItem.rev },
              { op: Operation.Remove, path: `/relations/${index}` }
            ],
            params.id,
            this.config.project
          );
          return {
            workItemId: params.id,
            removed: {
              id: attachmentGuid(relation.url),
              url: relation.url,
              name: relation.attributes?.name,
              comment: relation.attributes?.comment,
              resourceSize: relation.attributes?.resourceSize
            },
            rev: updated?.rev
          };
        } catch (error) {
          if (!isRevisionConflict(error) || attempt >= MAX_ATTACHMENT_REMOVE_ATTEMPTS) {
            if (isRevisionConflict(error)) {
              throw new Error(
                `Work item ${params.id} kept changing while the attachment was being removed ` +
                `(${attempt} attempts), so nothing was removed. Try again.`
              );
            }
            throw error;
          }
        }
      }
    } catch (error) {
      console.error(`Error removing attachment ${params.attachmentId} from work item ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Download an attachment's actual content, given the GUID `id` returned by
   * listWorkItemAttachments (listing only ever returns metadata, never the bytes).
   *
   * Prefer `savePath` over the inline default whenever the content isn't trivially small: the
   * server streams it straight to disk instead of it having to come back as a response value.
   * Without `savePath`, content is buffered and returned as `base64Content`, but rejected above
   * the same 1 KB decoded limit uploadAttachment enforces (MAX_BASE64_ATTACHMENT_BYTES) -
   * returning larger content inline would have to be regenerated token-by-token in the response.
   */
  public async getWorkItemAttachment(params: GetWorkItemAttachmentParams): Promise<WorkItemAttachmentContent> {
    try {
      const witApi = await this.getWorkItemTrackingApi();
      const contentStream = await witApi.getAttachmentContent(
        params.id,
        params.fileName,
        this.config.project
      );

      if (params.savePath) {
        const { savePath, size } = await downloadStreamToFile(contentStream, params.savePath);
        return { fileName: params.fileName, savePath, size };
      }

      const buffer = await this.bufferWithLimit(contentStream, MAX_BASE64_ATTACHMENT_BYTES);
      return { fileName: params.fileName, base64Content: buffer.toString('base64'), size: buffer.length };
    } catch (error) {
      console.error(`Error getting attachment content for ${params.id}:`, error);
      throw error;
    }
  }

  /**
   * Buffers a stream, but aborts and destroys it as soon as its content exceeds `limitBytes`,
   * instead of buffering the entire thing before checking - a large attachment would otherwise
   * be fully allocated on the server heap before being rejected.
   */
  private async bufferWithLimit(stream: NodeJS.ReadableStream, limitBytes: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream as AsyncIterable<Buffer | string>) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > limitBytes) {
        (stream as Readable).destroy();
        throw new Error(
          `Attachment content is too large to return inline (over ${limitBytes / 1024} KB decoded, ` +
          `limit is ${limitBytes / 1024} KB). Provide savePath to write it directly to disk instead.`
        );
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  }

  /**
   * Bulk create or update work items
   */
  public async bulkUpdateWorkItems(params: BulkWorkItemParams): Promise<any> {
    try {
      const results = [];
      
      for (const workItemParams of params.workItems) {
        if ('id' in workItemParams) {
          // It's an update
          const result = await this.updateWorkItem(workItemParams);
          results.push(result);
        } else {
          // It's a create
          const result = await this.createWorkItem(workItemParams);
          results.push(result);
        }
      }
      
      return {
        count: results.length,
        workItems: results
      };
    } catch (error) {
      console.error('Error in bulk work item operation:', error);
      throw error;
    }
  }
} 