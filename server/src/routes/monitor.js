import { Router } from 'express';
import { asyncHandler } from '../util.js';
import {
  getEdenaiBalance,
  getEdenaiUsage,
  edenaiDisplayConfig,
  probeUrls,
} from '../services/monitor.js';
import { claudeDisplayConfig, getClaudeUsage } from '../services/claude.js';

const router = Router();

// GET /api/monitor — EdenAI data + website reachability probes
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const display = edenaiDisplayConfig();
    const claudeDisplay = claudeDisplayConfig();
    const edenaiOn = display.enabled;

    const balancePromise = edenaiOn && display.values.includes('balance')
      ? getEdenaiBalance()
      : Promise.resolve(null);
    const usagePromise =
      edenaiOn && (display.values.includes('usage') || display.values.includes('calls'))
        ? getEdenaiUsage(display.periodDays)
        : Promise.resolve(null);
    const claudePromise = claudeDisplay.enabled
      ? getClaudeUsage(claudeDisplay)
      : Promise.resolve(null);

    const [balance, usage, claude, websites] = await Promise.all([
      balancePromise,
      usagePromise,
      claudePromise,
      probeUrls(),
    ]);

    const edenai = {};
    if (balance !== null) {
      edenai.balanceData = balance;
    }
    if (usage !== null) {
      edenai.usageData = usage;
    }
    edenai.display = display;

    const { credentialsPath: _path, ...claudePublicDisplay } = claudeDisplay;

    res.json({
      edenai,
      claude: { display: claudePublicDisplay, usageData: claude },
      websites,
      updatedAt: new Date().toISOString(),
    });
  })
);

export default router;
