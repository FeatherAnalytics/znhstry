import type { Metadata } from "next";
import { SiteNav } from "@/components/SiteNav";
import { API_ORIGIN, BULK_TABLES, ENDPOINTS, MARTS_ORIGIN, type Endpoint } from "@/lib/apiDocs";

export const metadata: Metadata = {
  title: "Zone History · API",
  description: "Zones, players, leaderboards and Atlantis as JSON. Free, read-only, no key.",
};

const STYLES = `
.api { max-width: 880px; padding: 20px 16px 64px; line-height: 1.55; }
.api h2 { margin: 40px 0 6px; font-size: 15px; scroll-margin-top: 16px; }
.api h3 { margin: 20px 0 6px; font-size: 13px; font-weight: 500; color: var(--text-dim); }
.api p { margin: 0 0 10px; }
.api ul { margin: 0 0 10px; padding-left: 18px; }
.api li { margin-bottom: 4px; }
.api a { color: var(--text); text-underline-offset: 3px; }
.api code { overflow-wrap: anywhere; }
.api :not(pre) > code { background: var(--ink-raised); border-radius: 3px; padding: 1px 4px; }
.api pre { margin: 0 0 12px; padding: 12px; overflow-x: auto; background: var(--ink-raised); border: 1px solid var(--hairline); border-radius: 3px; font: inherit; font-size: 12px; }
.api section { border-top: 1px solid var(--hairline); margin-top: 36px; }
.api section h2 { margin-top: 24px; }
.api-route { margin: 0 0 10px; overflow-wrap: anywhere; }
.api-route span { color: var(--text-dim); margin-right: 8px; }
.api-contents { columns: 2; column-gap: 32px; list-style: none; padding: 0 !important; }
.api-params { display: grid; grid-template-columns: max-content 1fr; gap: 6px 20px; margin: 0 0 12px; }
.api-params dd { margin: 0; color: var(--text-dim); }
.api-example { margin-bottom: 12px; }
.api-example a { display: block; font-size: 12px; overflow-wrap: anywhere; }
.api summary { cursor: pointer; margin: 12px 0 8px; }
@media (max-width: 640px) {
  .api-contents { columns: 1; }
  .api-params { grid-template-columns: 1fr; gap: 0; }
  .api-params dd { margin-bottom: 10px; }
}
`;

function EndpointSection({ endpoint }: { endpoint: Endpoint }) {
  return (
    <section id={endpoint.id}>
      <h2 className="display">{endpoint.title}</h2>
      <div className="api-route">
        <span>GET</span>
        {endpoint.path}
      </div>
      <p>{endpoint.summary}</p>
      {endpoint.parameters.length > 0 && (
        <dl className="api-params">
          {endpoint.parameters.map((parameter) => (
            <div key={parameter.name} style={{ display: "contents" }}>
              <dt>{parameter.name}</dt>
              <dd>{parameter.values}</dd>
            </div>
          ))}
        </dl>
      )}
      {endpoint.notes.length > 0 && (
        <ul>
          {endpoint.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <h3>Try it</h3>
      {endpoint.examples.map((example) => (
        <div className="api-example" key={example.path}>
          <div>{example.ask}</div>
          <a href={API_ORIGIN + example.path}>{example.path}</a>
        </div>
      ))}
      <details>
        <summary>What comes back</summary>
        <pre>{endpoint.response}</pre>
      </details>
    </section>
  );
}

export default function Page() {
  return (
    <main style={{ height: "100dvh", overflowY: "auto", background: "var(--ink)" }}>
      <style>{STYLES}</style>
      <header style={{ display: "flex", flexDirection: "column", gap: 3, padding: "12px 16px", borderBottom: "1px solid var(--hairline)" }}>
        <h1 className="display" style={{ margin: 0, fontSize: 18 }}>API</h1>
        <SiteNav />
      </header>
      <div className="api">
        <p>
          The data behind this site as JSON: zones, players, leaderboards, the Atlantis tournament and the Calculator. It is free, read-only and needs no key. Open a
          link to see the answer:
        </p>
        <p>
          <a href={`${API_ORIGIN}/v1/zones/1536350/nearby?radius=25&unit=mi`}>{API_ORIGIN}/v1/zones/1536350/nearby?radius=25&amp;unit=mi</a>
        </p>

        <h2 className="display">Endpoints</h2>
        <ul className="api-contents">
          {ENDPOINTS.map((endpoint) => (
            <li key={endpoint.id}>
              <a href={`#${endpoint.id}`}>{endpoint.title}</a>
            </li>
          ))}
        </ul>

        <h2 className="display">Good to know</h2>
        <ul>
          <li>
            <strong>Pick your fields.</strong> Every endpoint takes <code>fields</code>, a comma-separated list of what to return. Use a dot for a value inside another:{" "}
            <code>fields=zone_id,description,activity.swarm.net</code>. In a list it applies to each row, and a name is only checked when there is a row to check
            it against.
          </li>
          <li>
            <strong>Version 1 only grows.</strong> New fields, options and endpoints may appear under <code>/v1</code>. Nothing there now will be renamed or
            removed, or change its meaning, type or default; that would be a <code>/v2</code>. Write your code to ignore fields it does not know.
          </li>
          <li>
            <strong>A window opens at the end of <code>from</code> and closes at the end of <code>to</code>.</strong> So <code>from</code> is the day before the
            first one you want: <code>from=2026-11-30&amp;to=2026-12-31</code> is all of December. <code>days=7</code> is the last seven days ending at{" "}
            <code>to</code>.
          </li>
          <li>
            <strong>Null means not known.</strong> A field is not left out because it is empty. Some do depend on what you ask for: a zone&apos;s{" "}
            <code>activity</code> comes with a window, a leaderboard&apos;s change fields with <code>days</code>, <code>medals</code> when{" "}
            <code>fields</code> names it, and <code>daily=true</code> or an Atlantis <code>zone</code> changes what each reading holds.
          </li>
          <li>
            <strong>Zones, players and leaderboards update once a day,</strong> soon after midnight UTC. Atlantis updates every 5 minutes during a tournament.
          </li>
          <li>
            <strong>Zero can mean two things.</strong> <code>recorded: true</code> with zero bots is a zone that was emptied. <code>recorded: false</code> is a zone with no
            update on record yet.
          </li>
          <li>
            <strong>Limits.</strong> 60 requests a minute. Wide searches are 10 a minute: wider than 310 miles (500 km), or wider than 62 miles (100 km) when
            they look over <code>days</code>, which can then be at most 366. Past a rate you get a 429 with a <code>Retry-After</code> header; wait a minute.
            An answer served from the cache does not count. Asking for more than an endpoint allows, such as a radius past 2,000 km, is a 400 that says what
            the most is. Endpoints that accept <code>limit</code> return up to 100 rows by default, unless you send <code>all=true</code>.
          </li>
          <li>
            <strong>Mistakes are errors, not silence.</strong> A misspelled or repeated option returns a 400 saying what was wrong:{" "}
            <code>{`{"error": {"code": "invalid_parameter", "message": "..."}}`}</code>
          </li>
          <li>
            Dates and times are UTC. Values work in any case (<code>faction=Swarm</code>, <code>/players/POOPASCOOPA</code>). Parameter names are lowercase,
            and a field is named exactly as the response writes it (<code>fields=medals.Spy</code>). In a URL, write a space as %20.
          </li>
          <li>
            A zone&apos;s ID is its number in QONQR. This site&apos;s map shows it when you point at the zone, and{" "}
            <a href="#nearby-point">a search around a point</a> finds it from a latitude and longitude.
          </li>
        </ul>

        <h2 className="display">Everything at once</h2>
        <p>
          The API answers questions; it is not the way to copy the record. Every table behind it is a Parquet file that any DuckDB reads in place, and the{" "}
          <a href="/query/">Query page</a> runs SQL on them in your browser.
        </p>
        <dl className="api-params">
          {BULK_TABLES.map(({ what, tables }) => (
            <div key={what} style={{ display: "contents" }}>
              <dt>{what}</dt>
              <dd>
                {tables.map((table) => (
                  <a key={table} href={`${MARTS_ORIGIN}/${table}.parquet`} style={{ marginRight: 12 }}>
                    {table}
                  </a>
                ))}
              </dd>
            </div>
          ))}
        </dl>

        {ENDPOINTS.map((endpoint) => (
          <EndpointSection key={endpoint.id} endpoint={endpoint} />
        ))}
      </div>
    </main>
  );
}
