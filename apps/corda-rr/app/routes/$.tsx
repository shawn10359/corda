export async function loader() {
  throw new Response(null, { status: 404 });
}

export default function Splat() {
  return null;
}
