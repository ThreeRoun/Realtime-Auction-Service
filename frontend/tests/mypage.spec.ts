/// <reference types="node" />
import { test, expect } from "@playwright/test";
import { Buffer } from "node:buffer";

// 이슈 #149 - 사용자 조회 API(GET /api/users/{id})가 로그인한 사용자만 호출할 수 있게 바뀌었다.
// 마이페이지가 본인 정보를 조회할 때 토큰을 보내는지 확인한다. 안 보내면 엔진이 401을 주고 마이페이지가 깨진다.

// MyPage는 토큰의 sub(사용자 ID)를 읽어서 본인 정보를 조회한다. 서명은 확인하지 않으므로 가짜 서명으로 충분하다.
const base64url = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const ACCESS_TOKEN = `${base64url({ alg: "HS256", typ: "JWT" })}.${base64url({
  sub: "user-1",
})}.signature`;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((token) => {
    localStorage.setItem("accessToken", token);
    localStorage.setItem("expiresAt", "2099-01-01T00:00:00");
  }, ACCESS_TOKEN);

  // 내 경매 목록(등록한, 참여한)은 이 테스트와 상관없으니 빈 목록으로 응답한다
  await page.route(/\/api\/products\?.*/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });
});

test("마이페이지는 본인 정보를 조회할 때 토큰을 보내고 이메일과 크레딧을 보여준다", async ({ page }) => {
  let authorizationHeader: string | undefined;

  await page.route("**/api/users/user-1", async (route) => {
    authorizationHeader = route.request().headers()["authorization"];

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "user-1",
        username: "alice",
        email: "alice@test.com",
        credit: 500000,
        createdAt: "2026-11-01T10:00:00",
      }),
    });
  });

  await page.goto("http://localhost:5173/mypage");

  await expect(page.getByText("alice@test.com")).toBeVisible();
  await expect(page.getByText("500,000원")).toBeVisible();
  expect(authorizationHeader).toBe(`Bearer ${ACCESS_TOKEN}`);
});

test("사용자 조회가 401이면 로그인 정보를 지우고 다시 로그인하라고 안내한다", async ({ page }) => {
  await page.route("**/api/users/user-1", async (route) => {
    await route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({
        code: "UNAUTHORIZED",
        message: "토큰이 유효하지 않습니다",
      }),
    });
  });

  await page.goto("http://localhost:5173/mypage");

  // 마이페이지는 조회가 실패하면 같은 오류 문구를 내 정보와 경매 목록 각 구역에 모두 보여주므로 첫 번째만 확인한다
  await expect(
    page.getByText("로그인이 만료되었습니다. 다시 로그인해 주세요.").first()
  ).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("accessToken"))
  ).toBeNull();
});

// 이슈 #187 - 내가 등록한 경매와 낙찰받은 경매도 참여 중인 경매처럼 카드로 보여주고, 상태는 한글로 보여준다.
test("내가 등록한 경매와 낙찰받은 경매를 카드로 보여주고 상태를 한글로 표시한다", async ({ page }) => {
  const product = (overrides: object) => ({
    description: "설명",
    startingPrice: 10000,
    bidUnit: 1000,
    sellerUsername: "seller",
    startAt: "2026-11-01T10:00:00",
    endAt: "2099-01-01T00:00:00",
    winnerId: null,
    imageUrl: null,
    createdAt: "2026-11-01T10:00:00",
    ...overrides,
  });

  await page.route("**/api/users/user-1", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "user-1",
        username: "alice",
        email: "alice@test.com",
        credit: 500000,
        createdAt: "2026-11-01T10:00:00",
      }),
    });
  });
  await page.route(/\/api\/products\?sellerId=/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        product({ id: "p-1", title: "등록한 카메라", currentPrice: 30000, sellerId: "user-1", status: "IN_PROGRESS" }),
      ]),
    });
  });
  await page.route(/\/api\/products\?biddedByUserId=/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        product({
          id: "p-2",
          title: "낙찰받은 시계",
          currentPrice: 75000,
          sellerId: "user-2",
          status: "SOLD",
          endAt: "2026-11-02T10:00:00",
          winnerId: "user-1",
        }),
      ]),
    });
  });

  await page.goto("http://localhost:5173/mypage");

  const registered = page.locator("section", { has: page.getByRole("heading", { name: "내가 등록한 경매" }) });
  const registeredCard = registered.locator(".auction-card");
  await expect(registeredCard).toHaveCount(1);
  await expect(registeredCard.getByRole("heading", { name: "등록한 카메라" })).toBeVisible();
  await expect(registeredCard.getByText("상품 이미지 없음")).toBeVisible();
  await expect(registeredCard.getByText("현재가: 30,000원")).toBeVisible();
  await expect(
    registeredCard.locator(".auction-status-badge")
  ).toHaveText("진행 중");

  await expect(
    registeredCard.locator(".auction-status-badge")
  ).toBeVisible();
  await expect(registeredCard.getByText("남은 시간:")).toBeVisible();

  const won = page.locator("section", { has: page.getByRole("heading", { name: "내가 낙찰받은 경매" }) });
  const wonCard = won.locator(".auction-card");
  await expect(wonCard).toHaveCount(1);
  await expect(wonCard.getByText("낙찰가: 75,000원")).toBeVisible();

  await expect(
    wonCard.locator(".auction-status-badge")
  ).toHaveText("낙찰");

  await expect(
    wonCard.locator(".auction-status-badge")
  ).toBeVisible();
  // 끝난 경매에는 남은 시간을 보여주지 않는다
  await expect(wonCard.getByText("남은 시간:")).toHaveCount(0);
});

// 이슈 #188 - 참여 경매 목록 통합 및 상태별 탭 분류
test("참여 경매를 진행 중과 종료 탭으로 분류하고 개수를 표시한다", async ({ page }) => {
  const product = (id: string, title: string, status: string) => ({
    id,
    title,
    status,
    description: "테스트 상품",
    startingPrice: 10000,
    currentPrice: 20000,
    bidUnit: 1000,
    sellerId: "user-2",
    sellerUsername: "seller",
    startAt: "2026-11-01T10:00:00",
    endAt: ["IN_PROGRESS", "EXTENDED"].includes(status)
      ? "2099-01-01T00:00:00"
      : "2026-11-02T10:00:00",
    winnerId: null,
    imageUrl: null,
    createdAt: "2026-11-01T10:00:00",
  });

  await page.route("**/api/users/user-1", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "user-1",
        username: "alice",
        email: "alice@test.com",
        credit: 500000,
        availableCredit: 480000,
        createdAt: "2026-11-01T10:00:00",
      }),
    });
  });

  await page.route(/\/api\/products\?biddedByUserId=/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        product("p-1", "진행 중 상품", "IN_PROGRESS"),
        product("p-2", "마감 연장 상품", "EXTENDED"),
        product("p-3", "낙찰 상품", "SOLD"),
        product("p-4", "유찰 상품", "UNSOLD"),
        product("p-5", "완료 상품", "COMPLETED"),
        product("p-6", "취소 상품", "CANCELLED"),
      ]),
    });
  });

  await page.goto("http://localhost:5173/mypage");

  const participated = page.locator("section", {
    has: page.getByRole("heading", {
      name: "참여 중인 경매",
      exact: true,
    }),
  });

  const activeTab = participated.getByRole("button", {
    name: "진행 중 (2)",
    exact: true,
  });

  const endedTab = participated.getByRole("button", {
    name: "종료 (4)",
    exact: true,
  });

  // 기본 탭은 진행 중이다.
  await expect(activeTab).toHaveAttribute("aria-pressed", "true");
  await expect(endedTab).toHaveAttribute("aria-pressed", "false");
  await expect(participated.locator(".auction-card")).toHaveCount(2);

  await expect(participated.getByText("진행 중 상품", { exact: true })).toBeVisible();
  await expect(participated.getByText("마감 연장 상품", { exact: true })).toBeVisible();
  await expect(participated.getByText("낙찰 상품", { exact: true })).toHaveCount(0);

  // 종료 탭에서는 종료 상태 4종을 모두 표시한다.
  await endedTab.click();

  await expect(endedTab).toHaveAttribute("aria-pressed", "true");
  await expect(activeTab).toHaveAttribute("aria-pressed", "false");
  await expect(participated.locator(".auction-card")).toHaveCount(4);

  for (const title of ["낙찰 상품", "유찰 상품", "완료 상품", "취소 상품"]) {
    await expect(participated.getByText(title, { exact: true })).toBeVisible();
  }

  await expect(participated.getByText("마감 연장 상품", { exact: true })).toHaveCount(0);

  // 진행 중 탭으로 다시 전환할 수 있다.
  await activeTab.click();

  await expect(activeTab).toHaveAttribute("aria-pressed", "true");
  await expect(participated.locator(".auction-card")).toHaveCount(2);

  // 기존 종료된 경매 섹션은 제거되었다.
  await expect(
    page.getByRole("heading", { name: "종료된 경매", exact: true })
  ).toHaveCount(0);
});

// 이슈 #188 - 탭별 빈 경매 목록 안내
test("참여한 경매가 없으면 각 탭에 빈 목록 안내를 표시한다", async ({ page }) => {
  await page.route("**/api/users/user-1", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "user-1",
        username: "alice",
        email: "alice@test.com",
        credit: 500000,
        availableCredit: 500000,
        createdAt: "2026-11-01T10:00:00",
      }),
    });
  });

  await page.goto("http://localhost:5173/mypage");

  const participated = page.locator("section", {
    has: page.getByRole("heading", {
      name: "참여 중인 경매",
      exact: true,
    }),
  });

  const activeTab = participated.getByRole("button", {
    name: "진행 중 (0)",
    exact: true,
  });

  const endedTab = participated.getByRole("button", {
    name: "종료 (0)",
    exact: true,
  });

  await expect(activeTab).toHaveAttribute("aria-pressed", "true");
  await expect(
    participated.getByText("현재 참여 중인 경매가 없습니다.")
  ).toBeVisible();

  await endedTab.click();

  await expect(endedTab).toHaveAttribute("aria-pressed", "true");
  await expect(
    participated.getByText("종료된 경매가 없습니다.")
  ).toBeVisible();

  await expect(participated.locator(".auction-card")).toHaveCount(0);

  await activeTab.click();

  await expect(
    participated.getByText("현재 참여 중인 경매가 없습니다.")
  ).toBeVisible();
});

// 이슈 #192 - 마이페이지 크레딧 대시보드 및 사용 현황 시각화

test.describe("마이페이지 크레딧 대시보드", () => {
  async function mockCreditProfile(
    page: import("@playwright/test").Page,
    credit: number,
    availableCredit?: number
  ) {
    await page.route("**/api/users/user-1", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "user-1",
          username: "alice",
          email: "alice@test.com",
          credit,
          availableCredit,
          createdAt: "2026-11-01T10:00:00",
        }),
      });
    });
  }

  test("보유, 사용 가능, 입찰 잠금 크레딧과 사용 비율을 표시한다", async ({
    page,
  }) => {
    await mockCreditProfile(page, 500000, 375000);

    await page.goto("http://localhost:5173/mypage");

    const totalCard = page.locator(
      ".mypage-credit-card:not(.is-available):not(.is-locked)"
    );

    const availableCard = page.locator(
      ".mypage-credit-card.is-available"
    );

    const lockedCard = page.locator(
      ".mypage-credit-card.is-locked"
    );

    await expect(totalCard).toContainText("보유 크레딧");
    await expect(totalCard).toContainText("500,000원");

    await expect(availableCard).toContainText("사용 가능 크레딧");
    await expect(availableCard).toContainText("375,000원");

    await expect(lockedCard).toContainText("입찰 잠금 크레딧");
    await expect(lockedCard).toContainText("125,000원");

    await expect(
      page.getByRole("img", {
        name: "사용 가능 크레딧 75%, 입찰 잠금 크레딧 25%",
      })
    ).toBeVisible();

    await expect(
      page.locator(".mypage-credit-bar-available")
    ).toHaveAttribute("style", /width:\s*75%/);

    await expect(
      page.locator(".mypage-credit-bar-locked")
    ).toHaveAttribute("style", /width:\s*25%/);

    await expect(
      page.getByText("사용 가능 크레딧 (75%)", { exact: true })
    ).toBeVisible();

    await expect(
      page.getByText("입찰 잠금 크레딧 (25%)", { exact: true })
    ).toBeVisible();
  });

  test("잠금 크레딧이 없으면 사용 가능 비율을 100%로 표시한다", async ({
    page,
  }) => {
    await mockCreditProfile(page, 500000, 500000);

    await page.goto("http://localhost:5173/mypage");

    await expect(
      page.locator(".mypage-credit-card.is-available strong")
    ).toHaveText("500,000원");

    await expect(
      page.locator(".mypage-credit-card.is-locked strong")
    ).toHaveText("0원");

    await expect(
      page.getByRole("img", {
        name: "사용 가능 크레딧 100%, 입찰 잠금 크레딧 0%",
      })
    ).toBeVisible();

    await expect(
      page.locator(".mypage-credit-bar-available")
    ).toHaveAttribute("style", /width:\s*100%/);

    await expect(
      page.locator(".mypage-credit-bar-locked")
    ).toHaveAttribute("style", /width:\s*0%/);
  });

  test("사용 가능 크레딧 정보가 없으면 잠금 크레딧을 임의로 계산하지 않는다", async ({
    page,
  }) => {
    await mockCreditProfile(page, 500000);

    await page.goto("http://localhost:5173/mypage");

    await expect(
      page.locator(".mypage-credit-card.is-available strong")
    ).toHaveText("조회 불가");

    await expect(
      page.locator(".mypage-credit-card.is-locked strong")
    ).toHaveText("조회 불가");

    await expect(
      page.getByText(
        "사용 가능 크레딧 정보를 불러올 수 없습니다.",
        { exact: true }
      )
    ).toBeVisible();

    await expect(
      page.locator(".mypage-credit-bar")
    ).toHaveCount(0);
  });

  test("보유 크레딧이 0원이면 잘못된 비율 대신 안내 문구를 표시한다", async ({
    page,
  }) => {
    await mockCreditProfile(page, 0, 0);

    await page.goto("http://localhost:5173/mypage");

    await expect(
      page.locator(".mypage-credit-card strong")
    ).toHaveText(["0원", "0원", "0원"]);

    await expect(
      page.getByText(
        "현재 보유 중인 크레딧이 없습니다.",
        { exact: true }
      )
    ).toBeVisible();

    await expect(
      page.locator(".mypage-credit-bar")
    ).toHaveCount(0);
  });
});