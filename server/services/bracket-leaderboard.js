const { db } = require('../db/supabase');
const { calculateBracketScore, calculatePotentialPoints, ROUND_BOUNDARIES } = require('../utils/bracket-slots');

async function rankBrackets(challenge, viewerId) {
  const brackets = await db.getAll(`
    SELECT b.id, b.user_id, b.bracket_number, b.name, b.picks, b.tiebreaker_value, b.tiebreaker_scores, b.total_score, b.is_submitted, b.submitted_at,
           u.display_name
    FROM brackets b
    JOIN users u ON b.user_id = u.id
    WHERE b.challenge_id = $1 AND b.is_submitted = true
    ORDER BY b.total_score DESC, b.tiebreaker_value ASC
  `, [challenge.id]);

  // Build results from tournament_games if available, fall back to bracket_results
  const resultsMap = {};
  const eliminatedTeamIds = [];
  if (challenge.tournament_id) {
    const games = await db.getAll(
      `SELECT slot_number, espn_event_id, winning_team_espn_id as winning_team_id, losing_team_espn_id as losing_team_id,
              CASE WHEN winning_team_espn_id IS NULL THEN NULL WHEN winning_team_espn_id = team1_espn_id THEN team1_score ELSE team2_score END as winning_score,
              CASE WHEN winning_team_espn_id IS NULL THEN NULL WHEN winning_team_espn_id = team1_espn_id THEN team2_score ELSE team1_score END as losing_score,
              round, status, completed_at
       FROM tournament_games WHERE tournament_id = $1 AND slot_number IS NOT NULL`,
      [challenge.tournament_id]
    );
    for (const g of games) {
      resultsMap[g.slot_number] = g;
      if (g.status === 'final' && g.losing_team_id) eliminatedTeamIds.push(String(g.losing_team_id));
    }
  } else {
    const results = await db.getAll('SELECT * FROM bracket_results WHERE challenge_id = $1', [challenge.id]);
    for (const r of results) {
      resultsMap[r.slot_number] = r;
      if (r.status === 'final' && r.losing_team_id) eliminatedTeamIds.push(String(r.losing_team_id));
    }
  }

  const scoringSystem = challenge.scoring_system || [1, 2, 4, 8, 16, 32];

  const leaderboard = brackets.map((b, idx) => {
    const { roundScores, correctPicks, totalDecided, totalScore } = calculateBracketScore(b.picks || {}, resultsMap, scoringSystem);
    const potentialPoints = calculatePotentialPoints(b.picks || {}, resultsMap, scoringSystem);

    // Extract Final Four + Championship picks (slots 57-63) for preview
    const picks = b.picks || {};
    const finalFourPicks = {};
    for (let s = 57; s <= 63; s++) {
      if (picks[s] || picks[String(s)]) finalFourPicks[s] = picks[s] || picks[String(s)];
    }

    return {
      rank: idx + 1,
      bracketId: b.id,
      userId: b.user_id,
      displayName: b.display_name,
      bracketName: b.name,
      bracketNumber: b.bracket_number,
      totalScore,
      roundScores,
      correctPicks,
      totalDecided,
      potentialPoints,
      tiebreakerValue: b.tiebreaker_value,
      tiebreakerScores: b.tiebreaker_scores || null,
      championTeamId: picks[63] || picks['63'] || null,
      finalFourPicks,
      picks,
      isCurrentUser: b.user_id === viewerId,
    };
  });

  // Determine the current round (highest round with any decided games)
  let currentRound = 0;
  for (const r of Object.values(resultsMap)) {
    if (r.status === 'final') {
      const rb = ROUND_BOUNDARIES.find(rb => r.slot_number >= rb.start && r.slot_number <= rb.end);
      if (rb) {
        const roundIdx = ROUND_BOUNDARIES.indexOf(rb);
        if (roundIdx > currentRound) currentRound = roundIdx;
      }
    }
  }

  // Calculate actual championship total for tiebreaker comparison
  const champResult = resultsMap[63];
  let actualChampTotal = null;
  if (champResult && champResult.status === 'final' && champResult.winning_score != null && champResult.losing_score != null) {
    actualChampTotal = parseInt(champResult.winning_score) + parseInt(champResult.losing_score);
    // Add tiebreaker diff to each entry
    for (const entry of leaderboard) {
      if (entry.tiebreakerValue != null) {
        entry.tiebreakerDiff = Math.abs(entry.tiebreakerValue - actualChampTotal);
      }
    }
  }

  // Sort: total points → potential points → correct picks → current round points → tiebreaker
  function compare(a, b) {
    return b.totalScore - a.totalScore || b.potentialPoints - a.potentialPoints ||
      b.correctPicks - a.correctPicks || (b.roundScores[currentRound] - a.roundScores[currentRound]) ||
      (challenge.tiebreaker_type === 'total_score' && actualChampTotal !== null
        ? (a.tiebreakerDiff ?? Infinity) - (b.tiebreakerDiff ?? Infinity) : 0) || 0;
  }
  leaderboard.sort(compare);
  leaderboard.forEach((entry, index) => {
    entry.rank = index && compare(entry, leaderboard[index - 1]) === 0 ? leaderboard[index - 1].rank : index + 1;
  });
  return { leaderboard, results: resultsMap, scoringSystem, eliminatedTeamIds, actualChampTotal };
}

async function getFinalBoards(leagueIds) {
  const challenges = await db.getAll(`
    SELECT bc.* FROM bracket_challenges bc JOIN leagues l ON l.id=bc.league_id AND l.season=bc.season
    WHERE l.id=ANY($1) AND (
      EXISTS (SELECT 1 FROM tournament_games g WHERE g.tournament_id=bc.tournament_id AND g.slot_number=63 AND g.status='final')
      OR (bc.tournament_id IS NULL AND EXISTS
        (SELECT 1 FROM bracket_results r WHERE r.challenge_id=bc.id AND r.slot_number=63 AND r.status='final'))
    )`, [leagueIds]);
  const boards = {};
  for (const challenge of challenges) {
    boards[challenge.league_id] = (await rankBrackets(challenge)).leaderboard;
  }
  return boards;
}

function winners(board = []) {
  return [...new Map(board.filter(entry => entry.rank === 1).map(entry => [entry.userId, entry])).values()];
}

module.exports = { rankBrackets, getFinalBoards, winners };
