import { createRoot } from 'react-dom/client';
import { NBAPresentationCards } from './NBAPresentationCards';

createRoot(document.getElementById('root')!).render(<NBAPresentationCards operatorSession verifiedInitialRankings
  researchSessionId="53cecf96-0a0c-43f9-a47d-3cd610403ac6" date="2026-12-30"
  presentation={{ schemaVersion: 'deepside-nba-pick-presentation/1', outcome: 'RESEARCH_ONLY',
    requestedSort: 'BEST', sortStatus: 'SOURCE_ORDER', picks: [], researchRankings: [] }} />);