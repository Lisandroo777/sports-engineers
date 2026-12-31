import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { notFound } from 'next/navigation';
import NBAAvailabilityReview, { type AvailabilityScan } from '../../../components/NBAAvailabilityReview';

export const dynamic = 'force-dynamic';

export default async function AvailabilityReviewPage() {
  const file = process.env.NBA_AVAILABILITY_REVIEW_FILE;
  const expected = process.env.NBA_AVAILABILITY_REVIEW_SHA256;
  if (process.env.VERCEL_ENV || !file || !/^\/private\/tmp\/deepside-current-availability-20261205-[A-Za-z0-9]+\/result\.json$/.test(file)
    || !expected || !/^[a-f0-9]{64}$/.test(expected)) notFound();
  const bytes = await readFile(file);
  if (bytes.length > 8 * 1024 * 1024 || createHash('sha256').update(bytes).digest('hex') !== expected) notFound();
  const scan = JSON.parse(bytes.toString('utf8')) as AvailabilityScan;
  if (scan.schema !== 'deepside-current-public-availability/1' || scan.safety.paidRequests !== 0 || scan.safety.picksGenerated !== 0) notFound();
  return <NBAAvailabilityReview scan={scan} />;
}