import { WorkItemTools } from '../src/Tools/WorkItemTools';
import { WorkItemService } from '../src/Services/WorkItemService';
import { AzureDevOpsConfig } from '../src/Interfaces/AzureDevOps';

jest.mock('../src/Services/WorkItemService');

const MockedWorkItemService = WorkItemService as jest.MockedClass<typeof WorkItemService>;

const testConfig: AzureDevOpsConfig = {
  orgUrl: 'https://dev.azure.com/selerix',
  project: 'Engineering',
  personalAccessToken: 'fake-pat',
  isOnPremises: false,
  auth: { type: 'pat' }
};

describe('WorkItemTools tag methods', () => {
  let tools: WorkItemTools;
  let serviceInstance: jest.Mocked<WorkItemService>;

  beforeEach(() => {
    MockedWorkItemService.mockClear();
    tools = new WorkItemTools(testConfig);
    serviceInstance = MockedWorkItemService.mock.instances[0] as jest.Mocked<WorkItemService>;
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it.each(['addWorkItemTags', 'removeWorkItemTags'] as const)(
    '%s says what changed, or that nothing did',
    async (method) => {
      serviceInstance[method].mockResolvedValueOnce({ workItemId: 42, tags: ['RT'], changed: ['DD'], rev: 5 });
      const changed = await tools[method]({ id: 42, tags: ['DD'] });
      expect(changed.content[0].text).toContain('DD');
      expect(changed.content[0].text).toContain('42');

      serviceInstance[method].mockResolvedValueOnce({ workItemId: 42, tags: ['RT'], changed: [], rev: 5 });
      const unchanged = await tools[method]({ id: 42, tags: ['DD'] });
      expect(unchanged.content[0].text).toMatch(/no change/i);
    }
  );

  it.each(['addWorkItemTags', 'removeWorkItemTags'] as const)('%s reports errors', async (method) => {
    serviceInstance[method].mockRejectedValue(new Error('boom'));

    const result = await tools[method]({ id: 42, tags: ['DD'] });

    expect(result.isError).toBe(true);
  });
});
