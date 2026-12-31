import { useState, type ReactNode } from "react";
import type { AwardsPayload, PlayerAward, PredictionResult, SessionResponse } from "./types";

type AwardsView = Extract<SessionResponse["view"], { kind: "awards" }>;
type Category = "Players" | "Lists" | "Pairs" | "Predictions";

const icons = {
  trophy: "M7 3h10v6a5 5 0 0 1-10 0z M7 5H3v2a5 5 0 0 0 5 5 M17 5h4v2a5 5 0 0 1-5 5 M12 14v5 M8 21h8 M10 19h4",
  split: "M4 7h3c5 0 5 10 10 10h4 M17 13l4 4-4 4 M4 17h3c1.4 0 2.3-.8 3-1.8 M14 8.8c.8-1 1.7-1.8 3-1.8h4 M17 3l4 4-4 4",
  down: "M12 3v13 M6 10l6 6 6-6 M5 21h14",
  up: "M12 21V8 M6 14l6-6 6 6 M5 3h14",
  middle: "M5 4h14 M5 20h14 M3 10h18v4H3z",
  heart: "M12 21l-8-8C-2 6 7 0 12 7c5-7 14-1 8 6z",
  star: "M12 2l3 6.5 7 1-5 5 1 7-6-3.4-6 3.4 1-7-5-5 7-1z",
  match: "M6 6h12 M6 18h12 M2 12h20",
  streak: "M14 2L4 14h7l-1 8 10-13h-7z",
  mystery: "M7 8a5 5 0 1 1 8 4c-2 1-3 2-3 4 M12 20v1",
  target: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0 M12 12h.01"
};

function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <span className={`prize-icon icon-${name}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d={icons[name]} />
      </svg>
    </span>
  );
}

function percent(value: number) {
  return `${Number((value * 100).toFixed(1))}%`;
}

function Prize({ icon, label, winners, detail, children }: {
  icon: keyof typeof icons;
  label: string;
  winners: string[];
  detail: string;
  children?: ReactNode;
}) {
  return (
    <article className="round-prize">
      <Icon name={icon} />
      <div>
        <h3>{label}</h3>
        {winners.length > 2 ? (
          <details className="shared-winners">
            <summary>{winners[0]} + {winners.length - 1} more</summary>
            <p>{winners.join(" · ")}</p>
          </details>
        ) : <strong>{winners.join(" & ")}</strong>}
        <p>{detail}</p>
        {children}
      </div>
    </article>
  );
}

function PlayerPrizes({ awards }: { awards: AwardsPayload }) {
  const prizes: [PlayerAward | null, keyof typeof icons, string, (value: number) => string][] = [
    [awards.contrarian, "split", "Contrarian", value => `${percent(value)} average disagreement`],
    [awards.certifiedHater, "down", "Certified Hater", value => `${percent(value)} in the bottom tier`],
    [awards.goldenRetriever, "up", "Golden Retriever", value => `${percent(value)} in the top tier`],
    [awards.fenceSitter, "middle", "Fence Sitter", value => `${value} middle-tier ${value === 1 ? "placement" : "placements"}`]
  ];
  return (
    <>
      <div className="prize-grid">
        {prizes.map(([award, icon, label, describe]) => award && (
          <Prize key={label} icon={icon} label={label} winners={award.usernames} detail={describe(award.value)} />
        ))}
      </div>
      <details className="award-notes">
        <summary>How player awards work</summary>
        <p>These awards use final rankings after review. Contrarian compares each placement with everyone else’s on the same item. Opposite ends of a list count as 100% disagreement.</p>
        <p>Top and bottom percentages use all of each player’s placements. Fence Sitter counts the center tier, or both center tiers on even boards. Two-tier lists have no middle.</p>
      </details>
    </>
  );
}

function ListPrizes({ awards }: { awards: AwardsPayload }) {
  const { mostLikedTierList: liked, mostControversialTierList: split, mostAgreeableTierList: agreed } = awards;
  return (
    <div className="prize-list">
      {liked && <Prize icon="star" label="Most Liked Tier List" winners={[liked.title]}
        detail={`${liked.authorUsername} · ${liked.averageStars.toFixed(2)} stars`} />}
      {split && <Prize icon="split" label="Most Controversial Tier List" winners={[split.title]}
        detail={`${split.authorUsername} · ${percent(split.score)} disagreement`} />}
      {agreed && <Prize icon="match" label="Most Agreeable Tier List" winners={[agreed.title]}
        detail={`${agreed.authorUsername} · ${percent(1 - agreed.score)} agreement`} />}
    </div>
  );
}

function PairRanking({ title, pairs }: { title: string; pairs: AwardsPayload["mostAlignedPairs"] }) {
  if (!pairs.length) return null;
  return (
    <section className="pair-ranking">
      <h3>{title}</h3>
      <ol>
        {pairs.map(pair => (
          <li key={`${pair.playerAId}-${pair.playerBId}`}>
            <span>{pair.playerAUsername} + {pair.playerBUsername}</span>
            <strong>{percent(pair.score)}</strong>
          </li>
        ))}
      </ol>
    </section>
  );
}

function PairPrizes({ awards }: { awards: AwardsPayload }) {
  const [first, ...more] = awards.soulmates;
  return (
    <>
      {first && (
        <Prize icon="heart" label="Soulmates" winners={first.usernames}
          detail={`Identical submissions on “${first.title}” by ${first.authorUsername}`}>
          {more.length > 0 && (
            <details>
              <summary>{more.length} more {more.length === 1 ? "match" : "matches"}</summary>
              {more.map((match, index) => (
                <p key={index}>{match.usernames.join(" & ")} · “{match.title}” by {match.authorUsername}</p>
              ))}
            </details>
          )}
        </Prize>
      )}
      <div className="prize-grid">
        <PairRanking title="Most agreement" pairs={awards.mostAlignedPairs} />
        <PairRanking title="Most disagreement" pairs={awards.mostDifferentPairs} />
      </div>
    </>
  );
}

function PredictionRecap({ results }: { results: PredictionResult[] }) {
  const [page, setPage] = useState(0);
  const pageSize = 6;
  const pages = Math.ceil(results.length / pageSize);
  return (
    <div className="stack">
      <p>Guesses use answers submitted before review. Exact guesses earn 100 points. Each tier off costs an equal share.</p>
      {pages > 1 && (
        <div className="recap-controls">
          <button type="button" className="ghost-button" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
          <span aria-live="polite">{page + 1} / {pages}</span>
          <button type="button" className="ghost-button" disabled={page + 1 === pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
      <div className="prediction-results">
        {results.slice(page * pageSize, (page + 1) * pageSize).map((result, index) => (
          <article className="award-card" key={index}>
            <p className="eyebrow">{result.author} · {result.title}</p>
            <h3>{result.item}</h3>
            <div className="guess-comparison">
              <p>Your guess <strong>{result.guess}</strong></p>
              <p>{result.target} picked <strong>{result.actual}</strong></p>
            </div>
            <p>{result.distance === 0 ? "Exact match" : `${result.distance} ${result.distance === 1 ? "tier" : "tiers"} off`} · {result.score.toFixed(1)} points</p>
          </article>
        ))}
      </div>
    </div>
  );
}

function PredictionPrizes({ view }: { view: AwardsView }) {
  const { bestPredictors, oracle, unpredictable } = view.awards;
  const score = view.predictionScore;
  return (
    <>
      <div className="prize-list">
        {bestPredictors.length > 0 && (
          <Prize icon="target" label="Best Predictor" winners={bestPredictors.map(player => player.username)}
            detail={`${bestPredictors[0].score.toFixed(1)} / 100 average score`}>
            <details>
              <summary>How ties work</summary>
              <p>More exact guesses win, then the higher minimum score. Players still tied share the award.</p>
            </details>
          </Prize>
        )}
        {oracle && <Prize icon="streak" label="The Oracle" winners={oracle.usernames}
          detail={`${oracle.value} exact ${oracle.value === 1 ? "guess" : "guesses"} in a row`} />}
        {unpredictable && <Prize icon="mystery" label="Unpredictable" winners={unpredictable.usernames}
          detail={`Others averaged ${unpredictable.value.toFixed(1)} / 100 guessing their rankings`} />}
      </div>
      {score && (
        <details className="award-notes">
          <summary>Your prediction recap · {score.score.toFixed(1)} / 100 · {score.exact} exact</summary>
          <PredictionRecap results={view.predictions} />
        </details>
      )}
    </>
  );
}

export function RoundAwards({ view, busy, onReturnToLobby }: {
  view: AwardsView;
  busy: boolean;
  onReturnToLobby?: () => void;
}) {
  const { awards } = view;
  const categories: Category[] = [];
  if (awards.contrarian || awards.certifiedHater || awards.goldenRetriever || awards.fenceSitter) categories.push("Players");
  if (awards.mostLikedTierList || awards.mostControversialTierList || awards.mostAgreeableTierList) categories.push("Lists");
  if (awards.mostAlignedPairs.length || awards.mostDifferentPairs.length || awards.soulmates.length) categories.push("Pairs");
  if (awards.bestPredictors.length || view.predictionScore) categories.push("Predictions");
  const [active, setActive] = useState<Category>(categories[0]);

  return (
    <section className="panel round-awards">
      <div className="awards-heading">
        <h2><Icon name="trophy" />Round awards</h2>
        {onReturnToLobby && (
          <button type="button" className="primary-button" onClick={onReturnToLobby} disabled={busy}>Return to Lobby</button>
        )}
      </div>
      {categories.length > 1 && (
        <div role="group" aria-label="Award categories" className="award-categories">
          {categories.map(category => (
            <button key={category} type="button" aria-pressed={category === active} aria-controls="award-results"
              onClick={() => setActive(category)}>{category}</button>
          ))}
        </div>
      )}
      <section id="award-results" aria-label={active ? `${active} awards` : "Awards"} className="award-results" key={active}>
        {!categories.length && <p>No awards this round.</p>}
        {active === "Players" && <PlayerPrizes awards={awards} />}
        {active === "Lists" && <ListPrizes awards={awards} />}
        {active === "Pairs" && <PairPrizes awards={awards} />}
        {active === "Predictions" && <PredictionPrizes view={view} />}
      </section>
    </section>
  );
}
