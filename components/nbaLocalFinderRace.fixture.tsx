import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { NBALocalFinderSnapshot } from './NBALocalFinderSnapshot';

type Pending = { date: string; resolve: (value: Response) => void; reject: (error: Error) => void };
const pending: Pending[] = [];

Object.assign(window, {
  pendingSnapshotDates: () => pending.map(request => request.date),
  resolveSnapshot: (index: number, snapshot: object) => pending[index].resolve({ json: async () => snapshot } as Response),
  rejectSnapshot: (index: number) => pending[index].reject(new Error('Synthetic failure')),
});

window.fetch = (input) => new Promise((resolve, reject) => {
  pending.push({ date: new URL(String(input), location.origin).searchParams.get('date') ?? '', resolve, reject });
});

function Fixture() {
  const [date, setDate] = useState('2026-11-25');
  return <>
    <button onClick={() => setDate('2026-11-25')}>Date 25</button>
    <button onClick={() => setDate('2026-11-26')}>Date 26</button>
    <NBALocalFinderSnapshot date={date} />
  </>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);