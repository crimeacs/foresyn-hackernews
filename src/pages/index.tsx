// Root redirect to the HN engine. The engine lives under /hackernews/* so
// the path structure matches the original Foresyn monorepo without a
// search-and-replace pass. Move files up one level if you'd rather mount
// at /. See README → "Routing".
import type { GetServerSideProps } from "next";

export const getServerSideProps: GetServerSideProps = async () => ({
  redirect: { destination: "/hackernews", permanent: false },
});

export default function Root() {
  return null;
}
