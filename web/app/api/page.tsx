import type { Metadata } from "next";
import { SiteNav } from "@/components/SiteNav";
import { API_ORIGIN, ENDPOINTS, type Endpoint, type Example } from "@/lib/apiDocs";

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
.api-example a, .api-example code { display: block; font-size: 12px; overflow-wrap: anywhere; }
.api summary { cursor: pointer; margin: 12px 0 8px; }
@media (max-width: 640px) {
  .api-contents { columns: 1; }
  .api-params { grid-template-columns: 1fr; gap: 0; }
  .api-params dd { margin-bottom: 10px; }
}
`;

const curlPost = (path: string, body: string): string => `curl ${API_ORIGIN}${path} \\\n  -d '${body}'`;

function ExampleRequest({ example, endpoint }: { example: Example; endpoint: Endpoint }) {
  return (
    <div className="api-example">
      <div>{example.ask}</div>
      {example.body ? <pre>{curlPost(endpoint.path, example.body)}</pre> : <a href={API_ORIGIN + example.path}>{example.path}</a>}
    </div>
  );
}

function EndpointSection({ endpoint }: { endpoint: Endpoint }) {
  return (
    <section id={endpoint.id}>
      <h2 className="display">{endpoint.title}</h2>
      <div className="api-route">
        <span>{endpoint.method}</span>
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
        <ExampleRequest key={example.ask} example={example} endpoint={endpoint} />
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
            <code>fields=zone_id,description,activity.swarm.net</code>. In a list it applies to each row.
          </li>
          <li>
            <strong>Zone data is daily.</strong> Each day appears soon after midnight UTC. Atlantis updates every 5 minutes during a tournament.
          </li>
          <li>
            <strong>Zero can mean two things.</strong> <code>recorded: true</code> with zero bots is a zone that was emptied. <code>recorded: false</code> is a zone with no
            update on record yet.
          </li>
          <li>
            <strong>Limits.</strong> 60 requests a minute, and 10 a minute for searches wider than 310 miles (500 km). Past that you get a 429; wait a minute.
          </li>
          <li>
            <strong>Mistakes are errors, not silence.</strong> A misspelled option returns a 400 saying what was wrong:{" "}
            <code>{`{"error": {"code": "invalid_parameter", "message": "..."}}`}</code>
          </li>
          <li>Dates and times are UTC. Names and options work in any case. In a URL, write a space as %20.</li>
          <li>A zone&apos;s ID is its number in QONQR. This site&apos;s map shows it when you point at the zone.</li>
        </ul>

        {ENDPOINTS.map((endpoint) => (
          <EndpointSection key={endpoint.id} endpoint={endpoint} />
        ))}
      </div>
    </main>
  );
}
