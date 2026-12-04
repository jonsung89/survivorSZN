-- Read-only comparison of current membership totals with the surviving event history.
-- Review differences individually. Earlier seasons may lack missed slots or manual adjustments.
WITH losses AS (
  SELECT league_id, user_id, count(*) AS n FROM picks
  WHERE result = 'loss' GROUP BY league_id, user_id
), missed AS (
  SELECT member_id, count(*) AS n FROM survivor_missed_picks GROUP BY member_id
), adjustments AS (
  SELECT league_id, target_user_id, sum(CASE WHEN action = 'strike_added' THEN 1 ELSE -1 END) AS n
  FROM commissioner_actions WHERE action IN ('strike_added','strike_removed') GROUP BY league_id, target_user_id
), comparison AS (
  SELECT l.id AS league_id, l.season, m.id AS member_id, l.max_strikes, m.status, m.strikes,
         coalesce(p.n,0) AS recorded_losses, coalesce(s.n,0) AS recorded_misses,
         coalesce(a.n,0) AS manual_adjustment
  FROM league_members m JOIN leagues l ON l.id = m.league_id
  LEFT JOIN losses p ON p.league_id = l.id AND p.user_id = m.user_id
  LEFT JOIN missed s ON s.member_id = m.id
  LEFT JOIN adjustments a ON a.league_id = l.id AND a.target_user_id = m.user_id
  WHERE l.sport_id = 'nfl'
)
SELECT * FROM comparison
WHERE strikes <> greatest(0, recorded_losses + recorded_misses + manual_adjustment)
   OR (status = 'eliminated') <> (strikes >= max_strikes)
ORDER BY season, league_id, member_id;
