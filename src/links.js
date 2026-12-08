// Links shown in a CV: the full address, preceded by the logo of the site when it is recognised.
import { siteLogo } from './logos.js';

const SITES = {
  'github.com': 'github', 'github.io': 'github', 'gitlab.com': 'gitlab', 'bitbucket.org': 'bitbucket', 'codeberg.org': 'codeberg',
  'linkedin.com': 'linkedin', 'stackoverflow.com': 'stackoverflow', 'medium.com': 'medium', 'dev.to': 'devdotto',
  'hashnode.com': 'hashnode', 'hashnode.dev': 'hashnode', 'substack.com': 'substack', 'x.com': 'x', 'twitter.com': 'x',
  'bsky.app': 'bluesky', 'mastodon.social': 'mastodon', 'youtube.com': 'youtube', 'youtu.be': 'youtube',
  'instagram.com': 'instagram', 'facebook.com': 'facebook', 'behance.net': 'behance', 'dribbble.com': 'dribbble',
  'codepen.io': 'codepen', 'npmjs.com': 'npm', 'pypi.org': 'pypi', 'hub.docker.com': 'docker', 'kaggle.com': 'kaggle',
  'huggingface.co': 'huggingface', 'leetcode.com': 'leetcode', 'malt.fr': 'malt', 'malt.com': 'malt',
};

/** The address without what a reader does not need: protocol, "www." and final slash. */
export const linkLabel = (url) => String(url ?? '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');

export function linkLogo(url) {
  const host = linkLabel(url).split(/[/?#]/)[0].toLowerCase();
  const site = Object.keys(SITES).find((domain) => host === domain || host.endsWith(`.${domain}`));
  return site ? siteLogo(SITES[site]) : null;
}

/** LinkedIn, website and other links of a CV, without duplicates. */
export function linksOf(cv) {
  const seen = new Set();
  return [cv.linkedin, cv.website, ...(cv.links ?? [])]
    .map((url) => ({ label: linkLabel(url), logo: linkLogo(url) }))
    .filter(({ label }) => label && !seen.has(label.toLowerCase()) && seen.add(label.toLowerCase()));
}
