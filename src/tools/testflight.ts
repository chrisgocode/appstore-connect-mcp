/** TestFlight builds, groups and testers. */

import type { AppleClient } from '../client.js';
import { appId, boolean, lines, listOr, string, type Tool } from '../tool.js';

export const testflightTools: Tool[] = [
  {
    name: 'get_builds',
    description: 'List the 50 newest TestFlight builds of an app with version, build number, processing state and build ID',
    properties: { appId },
    required: ['appId'],
    effect: 'read',
    run: async (client, args) => {
      const { data, included = [] } = await client.get(
        `/v1/builds?filter[app]=${args.appId}&include=preReleaseVersion&sort=-uploadedDate&limit=50` +
        '&fields[builds]=version,processingState,uploadedDate,expired,preReleaseVersion&fields[preReleaseVersions]=version');
      const versions = new Map(included.map((v: any) => [v.id, v.attributes?.version]));
      return listOr(data.map(({ id, attributes: b, relationships }: any) =>
        `${versions.get(relationships?.preReleaseVersion?.data?.id) ?? 'unknown'} (${b.version}) ${b.processingState}${b.expired ? ', expired' : ''}, uploaded ${b.uploadedDate}, ID: ${id}`), 'No builds.');
    },
  },
  {
    name: 'list_beta_groups',
    description: 'List the TestFlight beta groups of an app',
    properties: { appId },
    required: ['appId'],
    effect: 'read',
    run: async (client, args) => {
      const { data } = await client.get(`/v1/apps/${args.appId}/betaGroups?limit=200`);
      return listOr(data.map(({ id, attributes: g }: any) =>
        `${g.name} (${g.isInternalGroup ? 'internal' : 'external'}), ID: ${id}` +
        (g.publicLinkEnabled ? `, public link: ${g.publicLink}${g.publicLinkLimitEnabled ? ` (limit ${g.publicLinkLimit})` : ''}` : '')), 'No beta groups.');
    },
  },
  {
    name: 'create_beta_group',
    description: 'Create a TestFlight group. Internal groups (the default) take only App Store Connect team members, get every build and need no Beta App Review.',
    properties: { appId, name: string(), internal: boolean() },
    required: ['appId', 'name'],
    effect: 'write',
    run: async (client, { appId, name, internal = true }) => {
      const { data } = await client.json('POST', '/v1/betaGroups', {
        data: {
          type: 'betaGroups',
          attributes: { name, isInternalGroup: internal, ...(internal && { hasAccessToAllBuilds: true }) },
          relationships: { app: { data: { type: 'apps', id: appId } } },
        },
      });
      return `Created the group ${name}. ID: ${data.id}`;
    },
  },
  {
    name: 'list_beta_testers',
    description: 'List the TestFlight testers of the whole team',
    effect: 'read',
    run: async (client) => {
      const { data } = await client.get('/v1/betaTesters?limit=200');
      return listOr(data.map(({ id, attributes: t }: any) =>
        lines(`${[t.firstName, t.lastName].filter(Boolean).join(' ') || 'No name'} (${t.email ?? 'no email'}) ${t.state ?? ''}, ID: ${id}`)), 'There are no testers.');
    },
  },
  {
    name: 'add_existing_tester',
    description: 'Add an existing tester (from list_beta_testers) to a TestFlight group by ID',
    properties: { groupId: string(), testerId: string() },
    required: ['groupId', 'testerId'],
    effect: 'write',
    run: async (client, { groupId, testerId }) => {
      await addToGroup(client, groupId, testerId);
      return 'Added.';
    },
  },
  {
    name: 'add_tester_to_beta_group',
    description: 'Add a tester to a TestFlight beta group by email, creating the tester if needed',
    properties: { groupId: string(), email: string(), firstName: string(), lastName: string() },
    required: ['groupId', 'email'],
    effect: 'write',
    run: async (client, { groupId, email, firstName, lastName }) => {
      let testerId: string;
      try {
        testerId = (await client.json('POST', '/v1/betaTesters', { data: { type: 'betaTesters', attributes: { email, firstName, lastName } } })).data.id;
      } catch (error) {
        // Most likely the tester exists already.
        testerId = (await client.get(`/v1/betaTesters?filter[email]=${encodeURIComponent(email)}`)).data[0]?.id;
        if (!testerId) throw error;
      }
      await addToGroup(client, groupId, testerId);
      return `Added ${email} to the group. Tester ID: ${testerId}`;
    },
  },
];

const addToGroup = (client: AppleClient, groupId: string, testerId: string) =>
  client.json('POST', `/v1/betaGroups/${groupId}/relationships/betaTesters`, { data: [{ type: 'betaTesters', id: testerId }] });
