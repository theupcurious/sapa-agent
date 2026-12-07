import { Demo } from "@/components/Demo";
import { loadEvalData } from "@/lib/evalData";

const REPO_URL = process.env.NEXT_PUBLIC_REPO_URL || "https://github.com/theupcurious/sapa-agent";
const VIDEO_URL = process.env.NEXT_PUBLIC_VIDEO_EMBED_URL;

export default async function Home() {
  const evals = await loadEvalData();
  return <Demo evals={evals} repoUrl={REPO_URL} videoUrl={VIDEO_URL} />;
}
