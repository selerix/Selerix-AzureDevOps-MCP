import { Operation } from 'azure-devops-node-api/interfaces/common/VSSInterfaces';
import { WorkItemService } from '../src/Services/WorkItemService';
import { AzureDevOpsConfig } from '../src/Interfaces/AzureDevOps';

const testConfig: AzureDevOpsConfig = {
  orgUrl: 'https://dev.azure.com/selerix',
  project: 'Engineering',
  personalAccessToken: 'fake-pat',
  isOnPremises: false,
  auth: { type: 'pat' }
};

const workItem = (rev: number, tags?: string) => ({
  id: 42,
  rev,
  fields: tags === undefined ? {} : { 'System.Tags': tags }
});

describe('WorkItemService tag methods', () => {
  let service: WorkItemService;
  let mockWitApi: { getWorkItem: jest.Mock; updateWorkItem: jest.Mock };

  beforeEach(() => {
    service = new WorkItemService(testConfig);
    mockWitApi = { getWorkItem: jest.fn(), updateWorkItem: jest.fn() };
    mockWitApi.updateWorkItem.mockResolvedValue({ id: 42, rev: 5 });
    (service as any).getWorkItemTrackingApi = jest.fn().mockResolvedValue(mockWitApi);
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  const patch = () => mockWitApi.updateWorkItem.mock.calls[0][1];

  describe('removeWorkItemTags', () => {
    it('removes one tag and keeps the others, guarded by the revision it read', async () => {
      mockWitApi.getWorkItem.mockResolvedValue(workItem(4, 'b3m; DD; Login. Admin; RT'));

      const result = await service.removeWorkItemTags({ id: 42, tags: ['b3m'] });

      expect(patch()).toEqual([
        { op: Operation.Test, path: '/rev', value: 4 },
        { op: Operation.Replace, path: '/fields/System.Tags', value: 'DD; Login. Admin; RT' }
      ]);
      expect(result).toEqual({
        workItemId: 42,
        tags: ['DD', 'Login. Admin', 'RT'],
        changed: ['b3m'],
        rev: 5
      });
    });

    it('matches tags without regard to case or surrounding spaces', async () => {
      mockWitApi.getWorkItem.mockResolvedValue(workItem(4, 'Smoke; RT'));

      const result = await service.removeWorkItemTags({ id: 42, tags: ['  smoke '] });

      expect(result.tags).toEqual(['RT']);
      expect(result.changed).toEqual(['Smoke']);
    });

    it('removes the field when the last tag is removed', async () => {
      mockWitApi.getWorkItem.mockResolvedValue(workItem(4, 'RT'));

      await service.removeWorkItemTags({ id: 42, tags: ['RT'] });

      expect(patch()[1]).toEqual({ op: Operation.Remove, path: '/fields/System.Tags' });
    });

    it('writes nothing when the work item has none of the tags', async () => {
      mockWitApi.getWorkItem.mockResolvedValue(workItem(4, 'RT'));

      const result = await service.removeWorkItemTags({ id: 42, tags: ['DD'] });

      expect(mockWitApi.updateWorkItem).not.toHaveBeenCalled();
      expect(result).toEqual({ workItemId: 42, tags: ['RT'], changed: [], rev: 4 });
    });
  });

  describe('addWorkItemTags', () => {
    it('appends new tags and skips ones already there', async () => {
      mockWitApi.getWorkItem.mockResolvedValue(workItem(4, 'DD; RT'));

      const result = await service.addWorkItemTags({ id: 42, tags: ['rt', 'Smoke', 'smoke'] });

      expect(patch()[1]).toEqual({
        op: Operation.Replace,
        path: '/fields/System.Tags',
        value: 'DD; RT; Smoke'
      });
      expect(result.changed).toEqual(['Smoke']);
    });

    it('adds the field when the work item has no tags yet', async () => {
      mockWitApi.getWorkItem.mockResolvedValue(workItem(1));

      await service.addWorkItemTags({ id: 42, tags: ['RT'] });

      expect(patch()[1]).toEqual({ op: Operation.Add, path: '/fields/System.Tags', value: 'RT' });
    });
  });

  describe('input and concurrency', () => {
    it.each([[[]], [['  ']], [['a;b']], [['a,b']]])('rejects tags %j without reading anything', async (tags) => {
      await expect(service.removeWorkItemTags({ id: 42, tags })).rejects.toThrow(/tag/i);
      expect(mockWitApi.getWorkItem).not.toHaveBeenCalled();
    });

    it('re-reads and retries when the work item changed in between, keeping the new tag', async () => {
      mockWitApi.getWorkItem
        .mockResolvedValueOnce(workItem(4, 'b3m; RT'))
        .mockResolvedValueOnce(workItem(5, 'b3m; RT; Late'));
      mockWitApi.updateWorkItem
        .mockRejectedValueOnce(Object.assign(new Error('conflict'), { statusCode: 412 }))
        .mockResolvedValueOnce({ id: 42, rev: 6 });

      const result = await service.removeWorkItemTags({ id: 42, tags: ['b3m'] });

      expect(result.tags).toEqual(['RT', 'Late']);
      expect(result.rev).toBe(6);
    });

    it('retries a revision mismatch that Azure DevOps returns as HTTP 400', async () => {
      mockWitApi.getWorkItem.mockResolvedValue(workItem(4, 'b3m; RT'));
      mockWitApi.updateWorkItem
        .mockRejectedValueOnce(Object.assign(
          new Error('The revision number does not match the expected value. Please refresh the data and try again.'),
          { statusCode: 400 }
        ))
        .mockResolvedValueOnce({ id: 42, rev: 6 });

      const result = await service.removeWorkItemTags({ id: 42, tags: ['b3m'] });

      expect(result.rev).toBe(6);
    });

    it('does not retry other HTTP 400 errors', async () => {
      mockWitApi.getWorkItem.mockResolvedValue(workItem(4, 'b3m'));
      mockWitApi.updateWorkItem.mockRejectedValue(
        Object.assign(new Error('TF401320: Rule Error'), { statusCode: 400 })
      );

      await expect(service.removeWorkItemTags({ id: 42, tags: ['b3m'] })).rejects.toThrow('TF401320');
      expect(mockWitApi.updateWorkItem).toHaveBeenCalledTimes(1);
    });

    it('gives up after three conflicts', async () => {
      mockWitApi.getWorkItem.mockResolvedValue(workItem(4, 'b3m'));
      mockWitApi.updateWorkItem.mockRejectedValue(
        Object.assign(new Error('conflict'), { statusCode: 412 })
      );

      await expect(service.removeWorkItemTags({ id: 42, tags: ['b3m'] })).rejects.toThrow(
        /kept changing/
      );
      expect(mockWitApi.updateWorkItem).toHaveBeenCalledTimes(3);
    });
  });
});
