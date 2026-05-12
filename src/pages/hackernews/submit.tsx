import { Chrome } from "@/components/hackernews/Chrome";
import { SubmitForm } from "@/components/hackernews/SubmitForm";
import { PageHead } from "@/components/hackernews/PageHead";
import { KeepInTouch } from "@/components/hackernews/KeepInTouch";
import styles from "@/styles/hackernews.module.css";

function SubmitPage() {
  return (
    <>
      <PageHead
        title="Submit a draft — Foresyn Hacker News"
        description="Paste a Hacker News draft. We score it against 39K real HN posts, simulate the comments you'd attract, and rewrite the title until something actually beats your score. Iterate before you submit."
        path="/submit"
      />
      <Chrome active="submit">
        <div className={styles.heroBlock}>
          <h1 className={styles.heroTitle}>Score your HN draft before you post.</h1>
          <p className={styles.heroSubtitle}>
            Paste a draft. We score it against 39K real HN posts, simulate the
            top comments you&apos;d attract — including the takedowns — and
            rewrite the title until something actually beats your score.
          </p>
        </div>
        <SubmitForm />
        <KeepInTouch />
      </Chrome>
    </>
  );
}

SubmitPage.requireAuth = false;
SubmitPage.useLayout = false;
export default SubmitPage;
