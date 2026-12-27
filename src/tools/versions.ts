/** App Store versions, their localizations, and App Review submissions. */

import type { AppleClient } from '../client.js';
import { appId, lines, listOr, platform, string, type Tool } from '../tool.js';
import { day } from './apps.js';

const versionId = string('App Store version ID, from list_app_store_versions');
const releaseType = string('Release after approval, manually, or on a date', ['MANUAL', 'AFTER_APPROVAL', 'SCHEDULED']);
const earliestReleaseDate = string('ISO 8601 date, required for SCHEDULED');

export const versionTools: Tool[] = [
  {
    name: 'list_app_store_versions',
    description: 'List all App Store versions of an app with state, release type and version ID',
    properties: { appId },
    required: ['appId'],
    effect: 'read',
    run: async (client, args) => {
      const { data } = await client.get(`/v1/apps/${args.appId}/appStoreVersions?limit=200`);
      return listOr(data.map(describeVersion), 'No App Store versions.');
    },
  },
  {
    name: 'get_app_store_version_details',
    description: "Read one App Store version before submitting it: state, release type, attached build, each localization (What's New, description length, keywords, screenshot counts) and open review submissions.",
    properties: { versionId },
    required: ['versionId'],
    effect: 'read',
    run: async (client, args) => {
      const v = await getVersion(client, args.versionId);
      return lines(
        `Version ${v.versionString} (${v.platform})`,
        `Version ID: ${v.id}`,
        `App ID: ${v.appId}`,
        `State: ${v.appStoreState}${v.appVersionState ? ` / ${v.appVersionState}` : ''}`,
        `Release type: ${v.releaseType}${v.earliestReleaseDate ? ` on ${v.earliestReleaseDate}` : ''}`,
        `Copyright: ${v.copyright ?? 'none'}`,
        `Build: ${v.build ? `${describeBuild(v.build)}, ${v.build.processingState}, ID: ${v.build.id}` : 'none attached'}`,
        `Review submissions: ${listOr(v.submissions.map(describeSubmission), 'none open', '; ')}`,
        'Localizations:',
        listOr(v.localizations.map((l) => lines(
          `  ${l.locale}`,
          `    What's New: ${l.whatsNew ? JSON.stringify(l.whatsNew) : 'EMPTY'}`,
          `    Description: ${l.description?.length ?? 0} characters`,
          `    Keywords: ${l.keywords ?? 'none'}`,
          `    Promotional text: ${l.promotionalText ?? 'none'}`,
          `    Support URL: ${l.supportUrl ?? 'none'}`,
          `    Screenshots: ${listOr(l.screenshots, 'none', ', ')}`,
        )), '  none'),
      );
    },
  },
  {
    name: 'create_app_store_version',
    description: 'Create a new App Store version of an app',
    properties: {
      appId, platform, versionString: string('e.g. "1.0.0"'), copyright: string(), releaseType, earliestReleaseDate,
      buildId: string('Build to attach, from get_builds'),
    },
    required: ['appId', 'platform', 'versionString'],
    effect: 'write',
    run: async (client, { appId, buildId, platform, versionString, copyright, releaseType = 'MANUAL', earliestReleaseDate }) => {
      const { data } = await client.json('POST', '/v1/appStoreVersions', {
        data: {
          type: 'appStoreVersions',
          attributes: { platform, versionString, copyright, releaseType, earliestReleaseDate },
          relationships: {
            app: { data: { type: 'apps', id: appId } },
            ...(buildId && { build: { data: { type: 'builds', id: buildId } } }),
          },
        },
      });
      return `Created ${describeVersion(data)}`;
    },
  },
  {
    name: 'update_app_store_version',
    description: "Change an App Store version's release type (release after approval, manually, or on a date) or copyright.",
    properties: { versionId, releaseType, earliestReleaseDate, copyright: string() },
    required: ['versionId'],
    effect: 'destructive',
    run: async (client, { versionId, ...changes }) => {
      const attributes = Object.fromEntries(Object.entries(changes).filter(([, value]) => value));
      const { data } = await client.json('PATCH', `/v1/appStoreVersions/${versionId}`, { data: { type: 'appStoreVersions', id: versionId, attributes } });
      return `Updated ${describeVersion(data)}`;
    },
  },
  {
    name: 'set_app_store_version_build',
    description: 'Attach a build to an App Store version, replacing any build already attached.',
    properties: { versionId, buildId: string('From get_builds') },
    required: ['versionId', 'buildId'],
    effect: 'destructive',
    run: async (client, { versionId, buildId }) => {
      await client.json('PATCH', `/v1/appStoreVersions/${versionId}/relationships/build`, { data: { type: 'builds', id: buildId } });
      return `The version now has build ${describeBuild(await getBuild(client, buildId))}, ID: ${buildId}`;
    },
  },
  {
    name: 'update_app_store_version_localization',
    description: "Change an App Store version's description, keywords, What's New (release notes), promotional text or URLs in one language, adding the language if needed. Fields you leave out keep their value.",
    properties: {
      versionId,
      locale: string('e.g. en-US'),
      description: string('Up to 4000 characters'),
      keywords: string('Comma-separated, up to 100 characters'),
      whatsNew: string('Release notes, up to 4000 characters'),
      promotionalText: string('Up to 170 characters'),
      supportUrl: string(),
      marketingUrl: string(),
    },
    required: ['versionId', 'locale'],
    effect: 'destructive',
    run: async (client, { versionId, locale, ...attributes }) => {
      const { data: existing } = await client.get(`/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=200`);
      const match = existing.find((l: any) => l.attributes.locale === locale);
      const type = 'appStoreVersionLocalizations';
      const { data } = match
        ? await client.json('PATCH', `/v1/${type}/${match.id}`, { data: { type, id: match.id, attributes } })
        : await client.json('POST', `/v1/${type}`, {
            data: { type, attributes: { locale, ...attributes }, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } } } },
          });
      return `${match ? 'Updated' : 'Created'} ${locale}: ${Object.keys(attributes).join(', ') || 'no fields'}. Localization ID: ${data.id}`;
    },
  },
  {
    name: 'list_review_submissions',
    description: "List an app's App Review submissions that are not complete (draft, waiting, in review, rejected) and the versions in each.",
    properties: { appId, platform },
    required: ['appId'],
    effect: 'read',
    run: async (client, args) => listOr((await getOpenSubmissions(client, args.appId, args.platform)).map(describeSubmission), 'No open review submissions.'),
  },
  {
    name: 'submit_app_store_version_for_review',
    description: "Send an App Store version to Apple App Review. Outward-facing and hard to undo: only call after the user explicitly approves submitting this version. Refuses if no build is attached or a localization has no What's New.",
    properties: { versionId },
    required: ['versionId'],
    effect: 'destructive',
    run: async (client, { versionId }) => {
      const version = await getVersion(client, versionId, { screenshots: false });
      if (!version.build) throw new Error(`Version ${version.versionString} has no build attached`);
      const missing = version.localizations.filter((l) => !l.whatsNew).map((l) => l.locale);
      if (missing.length) throw new Error(`What's New is empty for: ${missing.join(', ')}`);
      const subject = `version ${version.versionString} with build ${describeBuild(version.build)}`;

      const sent = version.submissions.find((s) => s.state !== 'READY_FOR_REVIEW' && s.versionIds.includes(versionId));
      if (sent) return `Already submitted: ${subject}. Submission ID: ${sent.id}, state: ${sent.state}`;

      // Apple allows one draft per app and platform, so use it if there is one.
      const draft = version.submissions.find((s) => s.state === 'READY_FOR_REVIEW');
      const submissionId = draft?.id ?? (await client.json('POST', '/v1/reviewSubmissions', {
        data: { type: 'reviewSubmissions', attributes: { platform: version.platform }, relationships: { app: { data: { type: 'apps', id: version.appId } } } },
      })).data.id;
      if (!draft?.versionIds.includes(versionId)) {
        await client.json('POST', '/v1/reviewSubmissionItems', {
          data: {
            type: 'reviewSubmissionItems',
            relationships: {
              reviewSubmission: { data: { type: 'reviewSubmissions', id: submissionId } },
              appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
            },
          },
        });
      }
      const state = await updateSubmission(client, submissionId, { submitted: true });
      return `Submitted ${subject} for review. Submission ID: ${submissionId}, state: ${state}`;
    },
  },
  {
    name: 'cancel_review_submission',
    description: 'Withdraw a submission from App Review so its version can be edited again. Only call after the user asks.',
    properties: { submissionId: string('From list_review_submissions') },
    required: ['submissionId'],
    effect: 'destructive',
    run: async (client, { submissionId }) => `Canceled submission ${submissionId}. State: ${await updateSubmission(client, submissionId, { canceled: true })}`,
  },
];

const describeVersion = ({ id, attributes: v }: any) =>
  `${v.platform} ${v.versionString} ${v.appStoreState}, release: ${v.releaseType ?? 'MANUAL'}${v.earliestReleaseDate ? ` on ${v.earliestReleaseDate}` : ''}, created ${day(v.createdDate)}, ID: ${id}`;

interface Build { id: string; version?: string; number?: string; processingState?: string }
const describeBuild = (build: Build) => `${build.version ?? '?'} (${build.number})`;

async function getBuild(client: AppleClient, id: string): Promise<Build> {
  const { data, included } = await client.get(`/v1/builds/${id}?include=preReleaseVersion`);
  const version = included?.find((item: any) => item.type === 'preReleaseVersions')?.attributes?.version;
  return { id, version, number: data.attributes?.version, processingState: data.attributes?.processingState };
}

async function getVersion(client: AppleClient, id: string, { screenshots = true } = {}) {
  const { data } = await client.get(`/v1/appStoreVersions/${id}?include=app,build`);
  const appId: string = data.relationships.app.data.id;
  const buildId = data.relationships.build?.data?.id;
  const [build, localizations, submissions] = await Promise.all([
    buildId ? getBuild(client, buildId) : null,
    getLocalizations(client, id, screenshots),
    getOpenSubmissions(client, appId, data.attributes.platform),
  ]);
  return { id, appId, ...data.attributes, build, localizations, submissions } as Record<string, any> & {
    build: Build | null; localizations: typeof localizations; submissions: typeof submissions;
  };
}

async function getLocalizations(client: AppleClient, versionId: string, screenshots: boolean) {
  const { data } = await client.get(`/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=200`);
  return Promise.all(data.map(async ({ id, attributes }: any) => {
    const sets = screenshots
      ? (await client.get(`/v1/appStoreVersionLocalizations/${id}/appScreenshotSets?include=appScreenshots&limit[appScreenshots]=10&limit=50`)).data
      : [];
    return { ...attributes, screenshots: sets.map((s: any) => `${s.attributes.screenshotDisplayType}: ${s.relationships?.appScreenshots?.data?.length ?? 0}`) };
  })) as Promise<(Record<string, any> & { screenshots: string[] })[]>;
}

interface Submission { id: string; state: string; platform: string; submittedDate?: string; versionIds: string[] }
const describeSubmission = (s: Submission) =>
  `${s.id} (${s.platform} ${s.state}${s.submittedDate ? `, submitted ${s.submittedDate}` : ''}, versions: ${s.versionIds.join(', ') || 'none'})`;

async function getOpenSubmissions(client: AppleClient, appId: string, platform?: string): Promise<Submission[]> {
  const states = 'READY_FOR_REVIEW,WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES,CANCELING';
  const { data } = await client.get(`/v1/reviewSubmissions?filter[app]=${appId}&filter[state]=${states}${platform ? `&filter[platform]=${platform}` : ''}&limit=20`);
  return Promise.all(data.map(async ({ id, attributes }: any) => {
    const items = await client.get(`/v1/reviewSubmissions/${id}/items?include=appStoreVersion&limit=50`);
    return { id, ...attributes, versionIds: items.data.map((item: any) => item.relationships?.appStoreVersion?.data?.id).filter(Boolean) };
  }));
}

async function updateSubmission(client: AppleClient, id: string, attributes: object): Promise<string | undefined> {
  const response = await client.json('PATCH', `/v1/reviewSubmissions/${id}`, { data: { type: 'reviewSubmissions', id, attributes } });
  return response.data?.attributes?.state;
}
