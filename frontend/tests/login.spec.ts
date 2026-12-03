import { test, expect } from "@playwright/test";

// 로그인 응답의 토큰 만료 시각 (엔진처럼 시간대 표시 없는 한국 시각).
// Navbar는 만료 시각이 지난 토큰을 지우므로, 고정 날짜를 쓰면 그 날짜가 지나는 순간 테스트가 깨진다 → 먼 미래로 둔다.
const EXPIRES_AT = "2099-01-01T00:00:00";

test("로그인 성공 시 인증 정보를 저장하고 메인 페이지로 이동한다", async ({ page }) => {
  await page.route("**/api/login", async (route) => {
    const request = route.request();

    expect(request.method()).toBe("POST");
    expect(request.postDataJSON()).toEqual({
      username: "test-user",
      password: "test-password",
    });

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        accessToken: "test-access-token",
        expiresAt: EXPIRES_AT,
      }),
    });
  });

  await page.route("**/api/products", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });

  await page.goto("http://localhost:5173/login");

  await page.getByLabel("사용자 이름").fill("test-user");
  await page.getByLabel("비밀번호").fill("test-password");
  await page.getByRole("button", { name: "로그인" }).click();

  await expect(page).toHaveURL("http://localhost:5173/");

  await expect
    .poll(() =>
      page.evaluate(() => ({
        accessToken: localStorage.getItem("accessToken"),
        username: localStorage.getItem("username"),
        expiresAt: localStorage.getItem("expiresAt"),
      }))
    )
    .toEqual({
      accessToken: "test-access-token",
      username: "test-user",
      expiresAt: EXPIRES_AT,
    });
});

test("로그인 후 상품 목록을 조회할 수 있다", async ({ page }) => {
  await page.route("**/api/login", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        accessToken: "test-access-token",
        expiresAt: EXPIRES_AT,
      }),
    });
  });

  await page.route("**/api/products", async (route) => {
    if (route.request().method() !== "GET") {
      return route.continue();
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: "test-product-1",
          title: "로그인 후 조회한 노트북",
          description: "로그인 후 상품 조회 테스트",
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
          createdAt: "2026-11-01T10:00:00Z",
        },
      ]),
    });
  });

  await page.goto("http://localhost:5173/login");

  await page.getByLabel("사용자 이름").fill("test-user");
  await page.getByLabel("비밀번호").fill("test-password");
  await page.getByRole("button", { name: "로그인" }).click();

  await expect(page).toHaveURL("http://localhost:5173/");

  await expect(page.getByText("로그인 후 조회한 노트북")).toBeVisible();
  await expect(page.getByText("현재가: 120,000원")).toBeVisible();

  await expect(
    page.getByRole("button", { name: "로그아웃" })
  ).toBeVisible();
});


test("로그인 실패 시 오류 메시지를 표시하고 로그인 페이지를 유지한다", async ({ page }) => {
  await page.route("**/api/login", async (route) => {
    await route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({
        message: "인증 실패",
      }),
    });
  });

  await page.goto("http://localhost:5173/login");

  await page.getByLabel("사용자 이름").fill("test-user");
  await page.getByLabel("비밀번호").fill("wrong-password");

  await page.getByRole("button", {
    name: "로그인",
    exact: true,
  }).click();

  await expect(page.getByRole("alert")).toHaveText(
    "로그인에 실패했습니다."
  );

  await expect(page).toHaveURL(
    "http://localhost:5173/login"
  );

  await expect(
    page.getByRole("button", {
      name: "로그인",
      exact: true,
    })
  ).toBeEnabled();

  expect(
    await page.evaluate(() =>
      localStorage.getItem("accessToken")
    )
  ).toBeNull();
});

test("로그인 요청 처리 중에는 제출 버튼을 비활성화한다", async ({ page }) => {
  let requestCount = 0;
  let releaseResponse!: () => void;

  const responseGate = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });

  await page.route("**/api/login", async (route) => {
    requestCount += 1;

    await responseGate;

    await route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({
        message: "인증 실패",
      }),
    });
  });

  await page.goto("http://localhost:5173/login");

  await page.getByLabel("사용자 이름").fill("test-user");
  await page.getByLabel("비밀번호").fill("test-password");

  try {
    await page.getByRole("button", {
      name: "로그인",
      exact: true,
    }).click();

    const submittingButton = page.getByRole("button", {
      name: "로그인 중...",
      exact: true,
    });

    await expect(submittingButton).toBeDisabled();

    await submittingButton.evaluate(
      (button: HTMLButtonElement) => button.click()
    );

    await expect.poll(() => requestCount).toBe(1);
  } finally {
    releaseResponse();
  }

  await expect(page.getByRole("alert")).toBeVisible();

  await expect(
    page.getByRole("button", {
      name: "로그인",
      exact: true,
    })
  ).toBeEnabled();

  expect(requestCount).toBe(1);
});

test("로그인 폼에서 회원가입 페이지로 이동할 수 있다", async ({ page }) => {
  await page.goto("http://localhost:5173/login");

  await page.locator(".auth-switch")
    .getByRole("link", { name: "회원가입" })
    .click();

  await expect(page).toHaveURL(
    "http://localhost:5173/signup"
  );

  await expect(
    page.getByRole("heading", {
      name: "회원가입",
      exact: true,
    })
  ).toBeVisible();
});