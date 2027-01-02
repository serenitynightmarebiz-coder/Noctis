import { Routes, Route, useLocation } from "react-router-dom";
import { AppShell } from "@astryxdesign/core/AppShell";
import { TopNav, TopNavHeading, TopNavItem } from "@astryxdesign/core/TopNav";
import { Stack } from "@astryxdesign/core/Stack";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { Link } from "@astryxdesign/core/Link";
import { Button } from "@astryxdesign/core/Button";
import { Home } from "./pages/Home";
import { Playground } from "./pages/Playground";
import { Docs } from "./pages/Docs";
import { Install } from "./pages/Install";
import { Benchmarks } from "./pages/Benchmarks";
import { Roadmap } from "./pages/Roadmap";
import { LANGUAGE, VERSION, EDITION } from "./brand";

const NAV = [
  { label: "Docs", href: "/docs" },
  { label: "Playground", href: "/playground" },
  { label: "Install", href: "/install" },
  { label: "Benchmarks", href: "/benchmarks" },
  { label: "Roadmap", href: "/roadmap" },
];

function NotFound() {
  return (
    <VStack gap={4}>
      <Heading level={1}>Page not found</Heading>
      <Text>That address is not part of this site.</Text>
      <HStack gap={3} wrap="wrap">
        <Button label="Go home" variant="primary" href="/" />
        <Button label="Read the docs" href="/docs" />
      </HStack>
    </VStack>
  );
}

function Footer() {
  return (
    <HStack gap={4} wrap="wrap" paddingBlock={4} vAlign="center">
      <Text type="supporting">
        {LANGUAGE} {VERSION}, edition {EDITION}
      </Text>
      <Text type="supporting">MIT license</Text>
      <Link href="/docs" type="supporting">
        Guide
      </Link>
      <Link href="/benchmarks" type="supporting">
        Benchmarks
      </Link>
      <Link href="/roadmap" type="supporting">
        Roadmap
      </Link>
    </HStack>
  );
}

export function App() {
  const path = useLocation().pathname;
  return (
    <AppShell
      height="auto"
      contentPadding={4}
      topNav={
        <TopNav
          heading={<TopNavHeading heading={LANGUAGE} headingHref="/" subheading="0.2" />}
        >
          {NAV.map((n) => (
            <TopNavItem
              key={n.href}
              label={n.label}
              href={n.href}
              isSelected={path === n.href || path.startsWith(n.href + "/")}
            />
          ))}
        </TopNav>
      }
    >
      <Stack direction="vertical" width="100%" hAlign="center" gap={8} paddingBlock={4}>
        <VStack width="100%" maxWidth={1040} gap={8}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/playground" element={<Playground />} />
            <Route path="/docs" element={<Docs />} />
            <Route path="/docs/:slug" element={<Docs />} />
            <Route path="/install" element={<Install />} />
            <Route path="/benchmarks" element={<Benchmarks />} />
            <Route path="/roadmap" element={<Roadmap />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
          <Footer />
        </VStack>
      </Stack>
    </AppShell>
  );
}
