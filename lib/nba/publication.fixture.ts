import { afterAll, beforeAll } from 'vitest';
import { NBA_PUBLICATION_STATUS, type NBAPublicationEligibility } from './publication';

export const fixturePublicationEligibility: NBAPublicationEligibility = {
  modelVersion: 'OFFLINE_TEST_MODEL_NOT_PRODUCTION', validationStatus: 'VALIDATED', publishable: true,
  probabilityValidated: true, evValidated: true, evidenceRefs: ['offline-fixture-probability-review', 'offline-fixture-price-ev-review'],
  reason: 'Test-only reviewed authorization; not a production model or live validation claim.',
};

export function installFixturePublicationAuthorization() {
  beforeAll(() => Object.defineProperty(NBA_PUBLICATION_STATUS, fixturePublicationEligibility.modelVersion,
    { value: fixturePublicationEligibility, configurable: true }));
  afterAll(() => Reflect.deleteProperty(NBA_PUBLICATION_STATUS, fixturePublicationEligibility.modelVersion));
}