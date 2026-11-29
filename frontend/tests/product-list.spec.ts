import {
  test,
  expect,
  type Page,
  type WebSocketRoute,
} from "@playwright/test";

test("상품 목록 페이지가 정상적으로 표시된다", async ({ page }) => {
  await page.route("**/api/products", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });

  await page.goto("http://localhost:5173/");

  await expect(
    page.getByRole("heading", { name: "경매 상품 목록" })
  ).toBeVisible();

  await expect(
    page.getByText("상품 목록을 불러오는 중입니다...")
  ).not.toBeVisible();
});

test("상품 목록에 상품 카드가 표시된다", async ({ page }) => {
  await page.route("**/api/products", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: "test-product-1",
          title: "테스트용 노트북",
          description: "Playwright 테스트 상품",
          startingPrice: 100000,
          currentPrice: 120000,
          bidUnit: 10000,
          sellerId: "seller-1",
          sellerUsername: "test-seller",
          status: "IN_PROGRESS",
          startAt: "2026-11-01T10:00:00Z",
          endAt: "2026-12-01T10:00:00Z",
          winnerId: null,
          imageUrl: null,
          createdAt: "2026-11-01T10:00:00Z"
        }
      ])
    });
  });

  await page.goto("http://localhost:5173/");

  await expect(page.getByText("테스트용 노트북")).toBeVisible();
  await expect(page.getByText("현재가: 120,000원")).toBeVisible();
});

test("실시간 입찰 이벤트가 상품 현재가에 반영된다", async ({ page }) => {
  await page.route("**/api/products", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{
        id: "test-product-1",
        title: "테스트용 노트북",
        description: "Playwright 테스트 상품",
        startingPrice: 100000,
        currentPrice: 120000,
        bidUnit: 10000,
        sellerId: "seller-1",
        sellerUsername: "test-seller",
        status: "IN_PROGRESS",
        startAt: "2026-11-01T10:00:00Z",
        endAt: "2026-12-01T10:00:00Z",
        winnerId: null,
        imageUrl: null,
        createdAt: "2026-11-01T10:00:00Z"
      }])
    });
  });

  
let sendBidEvent: (() => void) | undefined;

await page.routeWebSocket(/scope=lobby/, (ws) => {
  ws.onMessage(() => {});

  sendBidEvent = () => {
    ws.send(
      JSON.stringify({
        event: "bid_placed",
        product_id: "test-product-1",
        current_price: 150000,
      })
    );
  };
});


  await page.goto("http://localhost:5173/");

  await expect(page.getByText("현재가: 120,000원")).toBeVisible();

  await expect.poll(() => Boolean(sendBidEvent)).toBe(true);

  sendBidEvent!();

  await expect(page.getByText("현재가: 150,000원")).toBeVisible();
});

test("경매 마감 이벤트가 발생하면 해당 상품이 목록에서 제거된다", async ({ page }) => {
  let auctionClosed = false;
  await page.route("**/api/products", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: "test-product-1",
          title: "테스트용 노트북",
          description: "Playwright 테스트 상품",
          startingPrice: 100000,
          currentPrice: 120000,
          bidUnit: 10000,
          sellerId: "seller-1",
          sellerUsername: "test-seller",
          status: "IN_PROGRESS",
          startAt: "2026-11-01T10:00:00Z",
          endAt: "2026-12-01T10:00:00Z",
          winnerId: null,
          imageUrl: null,
          createdAt: "2026-11-01T10:00:00Z"
        },
        {
          id: "test-product-2",
          title: "테스트용 카메라",
          description: "Playwright 테스트 상품",
          startingPrice: 50000,
          currentPrice: 70000,
          bidUnit: 5000,
          sellerId: "seller-1",
          sellerUsername: "test-seller",
          status: "IN_PROGRESS",
          startAt: "2026-11-01T10:00:00Z",
          endAt: "2026-12-01T10:00:00Z",
          winnerId: null,
          imageUrl: null,
          createdAt: "2026-11-01T10:00:00Z"
        }
      ].filter((product) =>
        !auctionClosed || product.id !== "test-product-1"
      ))
    });
  });

  // StrictMode에서는 소켓이 두 번 열리므로 마지막으로 연결된 소켓으로 이벤트를 보낸다

  // StrictMode에서는 소켓이 두 번 열리므로 마지막으로 연결된 소켓으로 이벤트를 보낸다
  let sendClosedEvent!: () => void;

  await page.routeWebSocket(/scope=lobby/, (ws) => {
    ws.onMessage(() => {});
    sendClosedEvent = () => {
      ws.send(JSON.stringify({
        event: "auction_closed",
        product_id: "test-product-1",
        final_price: 150000
      }));
    };
  });

  await page.goto("http://localhost:5173/");

  await expect(page.getByText("테스트용 노트북")).toBeVisible();
  await expect(page.getByText("테스트용 카메라")).toBeVisible();

  auctionClosed = true;
  sendClosedEvent();

  await expect(page.getByText("테스트용 노트북")).not.toBeVisible();
  await expect(page.getByText("테스트용 카메라")).toBeVisible();
});

test("진행 중과 종료 탭을 전환하고 새로고침 및 뒤로 가기에도 선택한 탭이 유지된다", async ({ page }) => {
  const requestedStatuses: string[] = [];

  await page.route(/\/api\/products(\?.*)?$/, async (route) => {
    const url = new URL(route.request().url());
    requestedStatuses.push(url.searchParams.get("status") ?? "active");

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });

  await page.goto("http://localhost:5173/");

  const activeTab = page.getByRole("button", { name: "진행 중", exact: true });
  const endedTab = page.getByRole("button", { name: "종료", exact: true });

  await expect(activeTab).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("현재 진행 중인 경매가 없습니다.")).toBeVisible();
  expect(requestedStatuses).toContain("active");

  await endedTab.click();

  await expect(page).toHaveURL(/\?tab=ended$/);
  await expect(endedTab).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("종료된 경매가 없습니다.")).toBeVisible();
  expect(requestedStatuses).toContain("ended");

  await page.reload();

  await expect(endedTab).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("종료된 경매가 없습니다.")).toBeVisible();

  await activeTab.click();

  await expect(page).toHaveURL("http://localhost:5173/");
  await expect(activeTab).toHaveAttribute("aria-pressed", "true");

  await page.goBack();

  await expect(page).toHaveURL(/\?tab=ended$/);
  await expect(endedTab).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("종료된 경매가 없습니다.")).toBeVisible();
});

test("종료 탭에서 종료된 경매 상품과 상태 배지가 올바르게 표시된다", async ({ page }) => {
  const baseProduct = {
    description: "Playwright 종료 경매 테스트",
    startingPrice: 100000,
    currentPrice: 120000,
    bidUnit: 10000,
    sellerId: "seller-1",
    sellerUsername: "test-seller",
    startAt: "2026-01-01T10:00:00Z",
    endAt: "2026-01-02T10:00:00Z",
    winnerId: null,
    imageUrl: null,
    createdAt: "2026-01-01T10:00:00Z",
  };

  const endedProducts = [
    {
      ...baseProduct,
      id: "sold-product",
      title: "낙찰 테스트 상품",
      status: "SOLD",
      winnerId: "buyer-1",
    },
    {
      ...baseProduct,
      id: "unsold-product",
      title: "유찰 테스트 상품",
      status: "UNSOLD",
    },
    {
      ...baseProduct,
      id: "completed-product",
      title: "완료 테스트 상품",
      status: "COMPLETED",
      winnerId: "buyer-1",
    },
    {
      ...baseProduct,
      id: "cancelled-product",
      title: "취소 테스트 상품",
      status: "CANCELLED",
    },
  ];

  await page.route(/\/api\/products(\?.*)?$/, async (route) => {
    const url = new URL(route.request().url());
    const isEnded = url.searchParams.get("status") === "ended";

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(isEnded ? endedProducts : []),
    });
  });

  await page.goto("http://localhost:5173/");

  await expect(page.locator(".product-card")).toHaveCount(0);

  await page.getByRole("button", { name: "종료", exact: true }).click();

  await expect(page.locator(".product-card")).toHaveCount(4);

  await expect(
    page.locator(".auction-status-badge.status-sold")
  ).toHaveText("낙찰");

  await expect(
    page.locator(".auction-status-badge.status-unsold")
  ).toHaveText("유찰");

  await expect(
    page.locator(".auction-status-badge.status-completed")
  ).toHaveText("완료");

  await expect(
    page.locator(".auction-status-badge.status-cancelled")
  ).toHaveText("경매 취소");

  await expect(
    page.getByText("종료 시 가격: 120,000원", { exact: true })
  ).toHaveCount(4);

  await expect(
    page.getByRole("link", { name: "상세 보기", exact: true })
  ).toHaveCount(4);

  await expect(
    page.getByRole("link", { name: "경매 참여", exact: true })
  ).toHaveCount(0);
});

test("경매 취소 이벤트가 발생하면 진행 중 목록에서 제거되고 종료 목록에 표시된다", async ({ page }) => {
  let auctionCancelled = false;

  const product = {
    id: "cancel-test-product",
    title: "실시간 취소 테스트 상품",
    description: "Playwright 경매 취소 테스트",
    startingPrice: 100000,
    currentPrice: 100000,
    bidUnit: 10000,
    sellerId: "seller-1",
    sellerUsername: "test-seller",
    status: "IN_PROGRESS",
    startAt: "2026-01-01T10:00:00Z",
    endAt: "2099-12-01T10:00:00Z",
    winnerId: null,
    imageUrl: null,
    createdAt: "2026-01-01T10:00:00Z",
  };

  await page.route(/\/api\/products(\?.*)?$/, async (route) => {
    const url = new URL(route.request().url());
    const isEnded = url.searchParams.get("status") === "ended";

    const products = isEnded
      ? auctionCancelled
        ? [{ ...product, status: "CANCELLED" }]
        : []
      : auctionCancelled
        ? []
        : [product];

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(products),
    });
  });

  let sendCancelledEvent: (() => void) | undefined;

  await page.routeWebSocket(/scope=lobby/, (ws) => {
    ws.onMessage(() => {});

    sendCancelledEvent = () => {
      ws.send(JSON.stringify({
        event: "auction_cancelled",
        product_id: product.id,
      }));
    };
  });

  await page.goto("http://localhost:5173/");

  await expect(page.getByText(product.title)).toBeVisible();

  await expect.poll(() => Boolean(sendCancelledEvent)).toBe(true);

  auctionCancelled = true;
  sendCancelledEvent!();

  await expect(page.getByText(product.title)).not.toBeVisible();

  await expect(
    page.getByText("현재 진행 중인 경매가 없습니다.")
  ).toBeVisible();

  await page.getByRole("button", { name: "종료", exact: true }).click();

  await expect(page.getByText(product.title)).toBeVisible();

  await expect(
    page.locator(".auction-status-badge.status-cancelled")
  ).toHaveText("경매 취소");
});

// ========================================
// 상품 목록 정렬 기능 테스트 (#192)
// ========================================

async function mockSortableProducts(page: Page) {
  const now = Date.now();
  const hour = 60 * 60 * 1000;

  const baseProduct = {
    description: "상품 정렬 테스트",
    startingPrice: 10000,
    bidUnit: 10000,
    sellerId: "seller-1",
    sellerUsername: "test-seller",
    status: "IN_PROGRESS",
    startAt: new Date(now - hour).toISOString(),
    winnerId: null,
    imageUrl: null,
  };

  const products = [
    {
      ...baseProduct,
      id: "sort-a",
      title: "정렬 상품 A",
      currentPrice: 50000,
      createdAt: new Date(now - 4 * hour).toISOString(),
      endAt: new Date(now + 2 * hour).toISOString(),
    },
    {
      ...baseProduct,
      id: "sort-b",
      title: "정렬 상품 B",
      currentPrice: 100000,
      createdAt: new Date(now - 2 * hour).toISOString(),
      endAt: new Date(now + 3 * hour).toISOString(),
    },
    {
      ...baseProduct,
      id: "sort-c",
      title: "정렬 상품 C",
      currentPrice: 80000,
      createdAt: new Date(now - 3 * hour).toISOString(),
      endAt: new Date(now + hour).toISOString(),
    },
  ];

  const endedProducts = products.map((product, index) => ({
    ...product,
    status: "UNSOLD",
    startAt: new Date(now - 48 * hour).toISOString(),
    createdAt: new Date(now - (52 - index) * hour).toISOString(),
    endAt: new Date(now - (3 - index) * hour).toISOString(),
  }));

  let requestCount = 0;

  await page.route(
    /\/api\/products(?:\?.*)?$/,
    async (route) => {
      requestCount += 1;

      const url = new URL(route.request().url());
      const ended = url.searchParams.get("status") === "ended";

      await route.fulfill({
        status: 200,
        json: ended ? endedProducts : products,
      });
    }
  );

  let lobbySocket: WebSocketRoute | undefined;

  await page.routeWebSocket(/scope=lobby/, (ws) => {
    ws.onMessage(() => {});
    lobbySocket = ws;
  });

  await page.goto("http://localhost:5173/");

  const sortSelect = page.getByRole("combobox", {
    name: "상품 정렬 기준",
  });

  const titles = page.locator(".product-grid .product-card h3");

  await expect(titles).toHaveCount(3);
  await expect(sortSelect).toBeEnabled();

  await expect.poll(() => Boolean(lobbySocket)).toBe(true);

  return {
    sortSelect,
    titles,
    getRequestCount: () => requestCount,
    sendEvent: (event: Record<string, unknown>) => {
      lobbySocket!.send(JSON.stringify(event));
    },
    extendedEndAt: new Date(now + 4 * hour).toISOString(),
  };
}

test("상품 목록은 기본적으로 최신 등록순으로 정렬된다", async ({ page }) => {
  const { sortSelect, titles } = await mockSortableProducts(page);

  await expect(sortSelect).toHaveValue("latest");

  await expect(titles).toHaveText([
    "정렬 상품 B",
    "정렬 상품 C",
    "정렬 상품 A",
  ]);
});

test("상품 목록을 가격 낮은순과 높은순으로 정렬할 수 있다", async ({ page }) => {
  const { sortSelect, titles, getRequestCount } =
    await mockSortableProducts(page);

  const initialRequestCount = getRequestCount();

  await sortSelect.selectOption("price-asc");

  await expect(titles).toHaveText([
    "정렬 상품 A",
    "정렬 상품 C",
    "정렬 상품 B",
  ]);

  await sortSelect.selectOption("price-desc");

  await expect(titles).toHaveText([
    "정렬 상품 B",
    "정렬 상품 C",
    "정렬 상품 A",
  ]);

  expect(getRequestCount()).toBe(initialRequestCount);
});

test("진행 중과 종료 상품을 마감 시각 기준으로 정렬할 수 있다", async ({ page }) => {
  const { sortSelect, titles } = await mockSortableProducts(page);

  await sortSelect.selectOption("deadline");

  await expect(titles).toHaveText([
    "정렬 상품 C",
    "정렬 상품 A",
    "정렬 상품 B",
  ]);

  await page.getByRole("button", {
    name: "종료",
    exact: true,
  }).click();

  await expect(sortSelect).toBeEnabled();

  await sortSelect.selectOption("end-latest");

  await expect(titles).toHaveText([
    "정렬 상품 C",
    "정렬 상품 B",
    "정렬 상품 A",
  ]);
});

test("상품 목록 탭을 전환하면 정렬 기준과 옵션이 변경된다", async ({ page }) => {
  const { sortSelect } = await mockSortableProducts(page);

  await sortSelect.selectOption("deadline");

  await page.getByRole("button", {
    name: "종료",
    exact: true,
  }).click();

  await expect(sortSelect).toBeEnabled();
  await expect(sortSelect).toHaveValue("latest");

  await expect(sortSelect.locator("option")).toHaveText([
    "최신 등록순",
    "마감일 최신순",
    "가격 낮은순",
    "가격 높은순",
  ]);

  await sortSelect.selectOption("price-desc");

  await page.getByRole("button", {
    name: "진행 중",
    exact: true,
  }).click();

  await expect(sortSelect).toBeEnabled();
  await expect(sortSelect).toHaveValue("latest");

  await expect(sortSelect.locator("option")).toHaveText([
    "최신 등록순",
    "마감 임박순",
    "가격 낮은순",
    "가격 높은순",
  ]);
});

test("실시간 입찰로 현재가가 변경되면 상품이 재정렬된다", async ({ page }) => {
  const { sortSelect, titles, sendEvent } =
    await mockSortableProducts(page);

  await sortSelect.selectOption("price-asc");

  await expect(titles).toHaveText([
    "정렬 상품 A",
    "정렬 상품 C",
    "정렬 상품 B",
  ]);

  sendEvent({
    event: "bid_placed",
    product_id: "sort-a",
    current_price: 120000,
  });

  await expect(titles).toHaveText([
    "정렬 상품 C",
    "정렬 상품 B",
    "정렬 상품 A",
  ]);
});

test("실시간 입찰 취소로 현재가가 복원되면 상품이 재정렬된다", async ({ page }) => {
  const { sortSelect, titles, sendEvent } =
    await mockSortableProducts(page);

  await sortSelect.selectOption("price-asc");

  await expect(titles).toHaveText([
    "정렬 상품 A",
    "정렬 상품 C",
    "정렬 상품 B",
  ]);

  sendEvent({
    event: "bid_cancelled",
    product_id: "sort-b",
    current_price: 30000,
    top_bidder_id: "bidder-1",
    cancelled_bid_ids: ["cancelled-bid-1"],
  });

  await expect(titles).toHaveText([
    "정렬 상품 B",
    "정렬 상품 A",
    "정렬 상품 C",
  ]);
});

test("실시간 경매 연장으로 마감 시각이 변경되면 상품이 재정렬된다", async ({ page }) => {
  const { sortSelect, titles, sendEvent, extendedEndAt } =
    await mockSortableProducts(page);

  await sortSelect.selectOption("deadline");

  await expect(titles).toHaveText([
    "정렬 상품 C",
    "정렬 상품 A",
    "정렬 상품 B",
  ]);

  sendEvent({
    event: "auction_extended",
    product_id: "sort-c",
    new_end_at: extendedEndAt,
  });

  await expect(titles).toHaveText([
    "정렬 상품 A",
    "정렬 상품 B",
    "정렬 상품 C",
  ]);
});