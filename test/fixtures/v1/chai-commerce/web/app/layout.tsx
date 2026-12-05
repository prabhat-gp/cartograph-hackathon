export const metadata = { title: "chai-commerce", description: "Loose-leaf chai, delivered" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header>
          <a href="/">chai-commerce</a> · <a href="/cart">Cart</a>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
