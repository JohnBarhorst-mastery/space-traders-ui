export default function Dashboard({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <main className="flex-1 flex flex-col max-w-6xl w-full mx-auto px-6 py-6 gap-6">
      <div className="flex-1">{children}</div>
    </main>
  );
}
