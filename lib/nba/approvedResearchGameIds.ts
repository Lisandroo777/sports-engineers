export function approvedNBAResearchGameIds(approval: {
  selectedGameIds?: readonly string[];
  eventId?: string;
  operatorGrantGames?: readonly { gameId: string; eventId: string }[];
} | null | undefined): string[] {
  if (!approval) return [];
  return [...new Set([...(approval.selectedGameIds ?? []), ...(approval.eventId ? [approval.eventId] : []),
    ...(approval.operatorGrantGames ?? []).flatMap(game => [game.gameId, game.eventId])])];
}