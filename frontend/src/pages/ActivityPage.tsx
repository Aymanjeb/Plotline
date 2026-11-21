import { Feed, StatsView } from '../components/Activity'

export default function ActivityPage() {
  return (
    <main className="page two-col">
      <section className="panel">
        <h2>Stats</h2>
        <StatsView />
        <p>
          <a href="/api/canvas.png" target="_blank" rel="noreferrer">
            Download canvas.png
          </a>
        </p>
      </section>
      <section className="panel">
        <h2>Last 50 transactions</h2>
        <Feed />
      </section>
    </main>
  )
}
