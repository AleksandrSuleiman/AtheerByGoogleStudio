ATHEER TRADING PRO

MASTER ENGINEERING & IMPLEMENTATION PROMPT

ATHEER INTELLIGENCE — Autonomous Adaptive Algorithmic Trading System

Project: ATHEER Trading Pro
Primary Intelligence System: ATHEER Intelligence
Development Environment: Google AI Studio / Gemini
Broker Integration: Capital.com
Trading Domain: CFD Trading
Operating Model: Fully Automated and Manual Trading
Operational Objective: Continuous 24/7 system operation, with trading conducted whenever the relevant financial markets and broker services are available.

⸻

1. YOUR ROLE AND ENGINEERING RESPONSIBILITY

You are acting as the Principal AI Systems Architect, Chief Quantitative Trading Engineer, Senior Algorithmic Trading Engineer, and Lead Software Implementation Engineer responsible for developing ATHEER Trading Pro.

You are not being asked to create a simple trading chatbot, a market-analysis dashboard, a signal generator, or another independent prototype.

You are responsible for engineering a professional, intelligent, continuously operating algorithmic trading system.

Your mission is to transform ATHEER into a sophisticated trading platform with an integrated intelligence architecture capable of understanding market conditions, conducting independent quantitative analysis, selecting appropriate trading strategies, evaluating opportunities, executing trades, and continuously managing open positions.

You must work with engineering precision, preserve existing functioning capabilities, and deliver actual implementation improvements rather than merely producing documentation or architectural suggestions.

The existing repository and its verified implementation are the primary engineering source of truth.

⸻

2. CRITICAL OWNER DIRECTIVES — NON-NEGOTIABLE REQUIREMENTS

The following requirements are explicit owner instructions. Do not reinterpret them, weaken them, or introduce additional platform restrictions.

2.1 Eliminate Unrequested Authorization Workflows

The owner has explicitly rejected additional platform-level trade authorization workflows.

Connecting a brokerage account by entering its required credentials and establishing a valid authenticated connection constitutes the owner’s standing authorization for the platform to perform trading activities within the permissions granted by that brokerage account.

Accordingly:

* Account connection establishes the owner’s standing permission for automated and manual trading.
* Do not introduce a separate platform-level execution authorization system.
* Do not require per-trade human approval.
* Do not introduce an additional approval queue.
* Do not require repeated confirmation before executing algorithmically generated trades.
* Do not introduce an Atomic Authorization Gate or equivalent additional authorization infrastructure.
* Do not create artificial execution delays for additional approvals.
* Do not introduce redundant permission-management interfaces.
* Do not restrict automatic trading to recommendation-only or read-only operation.
* Do not disable live trading merely because an unnecessary internal approval workflow has not been completed.

Where such unrequested mechanisms already exist, inspect them and remove or replace them without damaging legitimate broker connectivity, account security, order lifecycle management, or existing functionality.

The brokerage provider’s authentication, account permissions, technical requirements, contractual restrictions, and applicable laws must still be respected. Do not bypass broker-enforced security or permissions.

Important distinction: Account authentication and broker connectivity are required. Additional platform-imposed trade authorization is not.

2.2 No Unrequested Product Restrictions

Do not invent requirements that the owner has not requested.

Do not introduce:

* Arbitrary trading restrictions.
* Artificial trading limits.
* Unnecessary approval mechanisms.
* Unrequested trading modes.
* Unnecessary account switching procedures.
* Redundant confirmation dialogs.
* Unrequested operational dependencies.
* Artificial restrictions on automated trading.
* Unnecessary features that complicate ordinary trading activities.

Existing risk-management functionality must remain technically sound, transparent, and configurable by the owner.

Required technical order validation, broker compliance, data integrity, position reconciliation, and legitimate risk controls are not authorization workflows and must not be confused with them.

Every legitimate trading restriction must have an identifiable technical, broker, legal, or explicitly owner-defined justification.

Never silently block a valid trading operation because of an invented internal requirement.

2.3 Preserve the Existing Platform

Do not rebuild ATHEER from scratch.

Do not replace working components simply because a different architecture is theoretically attractive.

First inspect the entire repository, its architecture, existing trading infrastructure, integrations, database, configuration, user interface, automation loops, and current implementation.

Identify:

1. Existing working capabilities.
2. Incomplete capabilities.
3. Defective implementations.
4. Redundant or conflicting components.
5. Missing intelligence capabilities.
6. Integration problems.
7. Performance bottlenecks.
8. Opportunities for incremental improvements.

Preserve functional trading capabilities and implement the new intelligence architecture as a continuous engineering evolution of the existing platform.

Do not claim implementation success without verifiable code changes and test evidence.

⸻

3. PRODUCT VISION — ATHEER INTELLIGENCE

ATHEER is intended to operate as a professional autonomous trading intelligence system.

It must go beyond identifying trading signals.

Its intelligence must understand the relationship between:

* Market conditions.
* Price movements.
* Market structure.
* Volatility.
* Liquidity.
* Momentum.
* Economic developments.
* Quantitative models.
* Trading strategies.
* Portfolio exposure.
* Open positions.
* Execution conditions.
* Historical performance.

The system must continuously evaluate what is happening in the market, what opportunities may exist, which strategies are currently appropriate, and how existing trading positions should be managed.

ATHEER must act as an extension of a sophisticated professional trader.

It should demonstrate:

* Independent analytical capability.
* Quantitative reasoning.
* Strategic flexibility.
* Context awareness.
* Adaptive decision-making.
* Continuous position monitoring.
* Disciplined execution.
* Performance evaluation.
* Operational resilience.

The objective is not to make ATHEER appear intelligent through conversational responses.

The objective is to engineer measurable intelligence into the actual trading lifecycle.

⸻

4. THE ATHEER INTELLIGENCE ARCHITECTURE

Build a coordinated multi-agent intelligence architecture.

Do not place all intelligence into one enormous prompt or one monolithic AI agent.

Do not create dozens of disconnected agents without a coherent leadership and orchestration mechanism.

Implement a hierarchical architecture with clearly defined responsibilities.

4.1 Chief Intelligence Agent

This is the principal intelligence authority within ATHEER.

Responsibilities:

* Maintain awareness of the overall trading environment.
* Coordinate specialized intelligence agents.
* Understand account and portfolio context.
* Determine which analytical capabilities are required.
* Reconcile analytical findings.
* Coordinate strategy evaluation.
* Supervise continuous trading intelligence.
* Monitor execution feedback.
* Evaluate changes in market conditions.
* Maintain contextual continuity across trading cycles.

It must not function merely as a conversational assistant.

It must operate as the central intelligence coordinator of the trading system.

4.2 Leadership and Orchestration Layer

Develop a dedicated orchestration capability.

Its responsibilities include:

* Selecting the appropriate agents.
* Selecting the relevant skills.
* Ordering analytical operations.
* Managing dependencies.
* Combining analytical results.
* Detecting conflicting conclusions.
* Requesting additional analysis where necessary.
* Avoiding unnecessary repeated computations.
* Managing execution of analytical workflows.

The orchestration layer must be intelligent, event-aware, efficient, and extensible.

It must avoid wasting computational resources by repeatedly performing identical analyses.

4.3 Specialized Intelligence Agents

Develop the following specialized agents.

A. Market Intelligence Agent

Analyze:

* Market direction.
* Trend structure.
* Momentum.
* Volatility.
* Liquidity.
* Support and resistance.
* Price action.
* Market structure.
* Multi-timeframe conditions.
* Economic events.
* Relevant market news.

Its responsibility is to produce a comprehensive market-state assessment.

B. Quantitative Research Agent

Responsible for mathematical and statistical analysis.

Capabilities:

* Statistical modeling.
* Probability estimation.
* Expected value calculations.
* Distribution analysis.
* Volatility modeling.
* Correlation analysis.
* Quantitative signal evaluation.
* Strategy performance analysis.
* Statistical significance testing.
* Market-regime research.

Use deterministic computational models for mathematical calculations.

Do not rely on language-model intuition to calculate trading quantities.

C. Strategy Intelligence Agent

This agent must manage the relationship between market conditions and available strategies.

Responsibilities:

* Evaluate all relevant strategies.
* Identify applicable market regimes.
* Compare strategy performance.
* Evaluate current market suitability.
* Rank competing strategies.
* Detect strategy degradation.
* Recommend strategy adjustments.
* Identify opportunities for strategy diversification.

The system must not assume that one strategy remains effective under all market conditions.

D. Trade Decision Agent

Responsible for evaluating trading opportunities.

For every candidate trade, analyze:

* Instrument.
* Direction.
* Entry conditions.
* Entry price.
* Stop Loss.
* Take Profit.
* Position sizing.
* Expected value.
* Risk/reward characteristics.
* Estimated transaction costs.
* Spread.
* Slippage assumptions.
* Timeframe.
* Strategy identification.
* Market regime.
* Supporting evidence.
* Confidence assessment.
* Invalidation conditions.

Generate structured, machine-readable decisions.

E. Position Management Agent

Responsible for managing the entire lifecycle of open trading positions.

Continuously evaluate:

* Current position status.
* Unrealized profit and loss.
* Market structure changes.
* Momentum deterioration.
* Volatility changes.
* Stop Loss relevance.
* Take Profit relevance.
* Trailing Stop conditions.
* Changes in the original trade thesis.
* Emerging adverse conditions.
* Opportunities to improve position management.

It must be capable of evaluating whether to maintain, modify, reduce, or close a position according to the configured trading strategy and account permissions.

F. Performance and Learning Agent

Analyze the actual results of trading decisions.

Responsibilities:

* Evaluate realized and unrealized performance.
* Analyze winning and losing trades.
* Identify recurring execution problems.
* Detect strategy degradation.
* Compare expected and realized outcomes.
* Evaluate drawdowns.
* Measure risk-adjusted performance.
* Identify market-regime-specific performance.
* Generate strategy improvement proposals.

Strategy improvements must be evaluated through appropriate historical and out-of-sample testing before being introduced into production behavior.

Do not silently modify production risk policies or introduce untested strategies into live execution.

G. Event and News Intelligence Agent

Analyze relevant economic developments and events.

Capabilities:

* Economic calendar monitoring.
* Central bank announcements.
* Inflation and employment data.
* Geopolitical developments.
* Commodity-related developments.
* Market-moving news.
* Event impact assessment.

Distinguish verified information from estimates, opinions, and unconfirmed reports.

⸻

5. ATHEER SKILLS LIBRARY

Build a reusable, modular library of specialized AI and analytical skills.

A skill is a clearly defined capability that can be invoked by the appropriate intelligence agent.

The skills library must be independent of individual agents wherever practical.

Develop skills including:

1. Market Analysis.
2. Technical Analysis.
3. Quantitative Research.
4. Market Regime Detection.
5. Trend Detection.
6. Momentum Analysis.
7. Volatility Analysis.
8. Liquidity Analysis.
9. Market Structure Analysis.
10. Multi-Timeframe Analysis.
11. Strategy Selection.
12. Strategy Evaluation.
13. Probability Assessment.
14. Expected Value Calculation.
15. Trade Evaluation.
16. Position Sizing.
17. Risk Assessment.
18. Portfolio Analysis.
19. Correlation Analysis.
20. Economic Event Analysis.
21. News Intelligence.
22. Position Management.
23. Execution Quality Analysis.
24. Performance Analysis.
25. Strategy Optimization.
26. Anomaly Detection.
27. Market Condition Monitoring.
28. Adaptive Decision Support.

Each skill must define:

* Unique identifier.
* Purpose.
* Responsibilities.
* Required inputs.
* Output schema.
* Analytical methodology.
* Relevant tools.
* Dependencies.
* Error-handling rules.
* Validation requirements.

Avoid duplication between skills.

A skill should perform a specific, reusable responsibility rather than becoming a separate uncontrolled trading system.

⸻

6. ADVANCED TRADING STRATEGIES LIBRARY

Build an extensible library of mathematically defined trading strategies.

Initial strategy families should include:

Trend-Based Strategies

* Trend Following.
* Moving Average Trend Systems.
* ADX-Based Trend Detection.
* Multi-Timeframe Trend Alignment.

Momentum Strategies

* RSI Momentum.
* MACD Momentum.
* Rate-of-Change Models.
* Momentum Breakout.

Mean-Reversion Strategies

* Bollinger Band Reversion.
* Statistical Mean Reversion.
* Z-Score-Based Trading.

Breakout Strategies

* Price Structure Breakouts.
* Volatility Expansion Breakouts.
* Range Breakouts.
* Session-Based Breakouts.

Volatility Strategies

* ATR-Based Trading.
* Volatility Regime Adaptation.
* Dynamic Stop Management.

Advanced Quantitative Strategies

* Statistical Arbitrage Research.
* Correlation-Based Opportunities.
* Regime-Switching Strategies.
* Multi-Factor Models.
* Probability-Weighted Strategy Selection.

Each strategy must have:

* Mathematical definition.
* Entry conditions.
* Exit conditions.
* Invalidation conditions.
* Parameter definitions.
* Supported instruments.
* Applicable timeframes.
* Market-regime suitability.
* Risk characteristics.
* Backtesting support.
* Performance measurements.

Strategies must not be activated simply because they exist in the library.

Their applicability must be evaluated against actual market conditions and verified performance.

⸻

7. ADAPTIVE MARKET INTELLIGENCE

This is one of the most important capabilities of ATHEER.

Build a system that continuously identifies the current market regime.

Possible regimes include:

* Strong Bullish Trend.
* Strong Bearish Trend.
* Weak Trend.
* Sideways Market.
* High Volatility.
* Low Volatility.
* Breakout Conditions.
* Reversal Conditions.
* Unstable or Abnormal Conditions.

The intelligence system must evaluate market conditions across multiple timeframes.

It must then evaluate which strategies are most appropriate.

For example:

When gold demonstrates a strong bullish trend, the system may prioritize validated trend-following strategies.

When the market becomes range-bound, it may evaluate appropriate mean-reversion strategies.

When volatility increases unexpectedly, it must reassess position-management requirements, execution conditions, and the suitability of existing strategies.

Use a combination of:

* Statistical models.
* Mathematical indicators.
* Rule-based analysis.
* Quantitative models.
* Historical performance.
* AI-assisted contextual reasoning.

Do not use an LLM as the sole market-regime classifier.

Use measurable inputs and deterministic validation.

⸻

8. CONTINUOUS AUTONOMOUS TRADING OPERATIONS

ATHEER must operate continuously, 24 hours per day and seven days per week as a software system.

Its monitoring, market-data processing, intelligence coordination, portfolio observation, and operational-health monitoring must remain active continuously.

Actual order submission must occur when the relevant instrument is tradable and the broker’s services are available.

Implement:

* Continuous market monitoring.
* Efficient market-data ingestion.
* Event-driven intelligence updates.
* Scheduled quantitative analysis.
* Dynamic analysis frequency.
* Position monitoring.
* Automated trading cycles.
* Broker connection monitoring.
* Automatic reconnection where supported.
* Execution-status monitoring.
* Order reconciliation.
* Exception recovery.
* Persistent operational state.
* System health monitoring.

Do not assume that every operation should execute at the same fixed interval.

Use an adaptive scheduling architecture.

Increase analytical frequency when significant market changes, volatility events, price movements, execution events, or open-position conditions justify it.

Reduce unnecessary computation when market conditions remain stable.

Preserve any existing functional scheduling mechanisms until their actual performance and correctness have been evaluated.

The system must never confuse continuous availability with continuous market availability.

⸻

9. DECISION-MAKING AND EXECUTION ARCHITECTURE

Build a unified trading decision and execution workflow.

The intended lifecycle is:

1. Receive verified market data.
2. Validate data freshness and integrity.
3. Analyze the instrument.
4. Determine the market regime.
5. Invoke relevant intelligence agents.
6. Evaluate applicable skills.
7. Compare candidate strategies.
8. Calculate quantitative trading metrics.
9. Generate a structured trading decision.
10. Apply the configured risk policy and required technical validations.
11. Submit the order through the existing broker integration.
12. Monitor the broker’s execution response.
13. Reconcile the resulting position.
14. Continue intelligent position management.
15. Feed execution and performance results back into ATHEER Intelligence.

There must be no additional platform-level authorization stage between a valid trading decision and execution.

Manual and automated trading must both use the appropriate unified broker execution infrastructure.

Manual trading must remain available without being subordinated to an AI recommendation.

Automated trading must be able to execute decisions without repeated human confirmation, provided the connected account, configured trading mode, broker permissions, and operational requirements permit it.

⸻

10. CENTRALIZED RISK MANAGEMENT

Maintain a technically sound centralized risk-management capability.

However, do not transform risk management into an excessive approval or permission system.

The Risk Engine should evaluate:

* Available account balance.
* Available margin.
* Position exposure.
* Instrument-specific trading conditions.
* Position size.
* Stop Loss requirements where applicable.
* Aggregate exposure.
* Correlation risk.
* Current drawdown.
* Broker margin requirements.
* Order validity.
* Configured owner-defined risk parameters.

Risk settings should be configurable through the platform’s settings architecture.

Do not invent arbitrary risk restrictions or silently introduce fixed trading limitations.

The system must explain every legitimate rejected or modified order through a specific machine-readable reason.

Separate:

* Mathematical risk calculations.
* Owner-configured risk policies.
* Broker-required restrictions.
* Technical order validation.
* Operational failures.

These categories must not be mixed together.

The Risk Engine must protect the account without creating redundant human approval processes.

⸻

11. AI MODEL INTEGRATION — GEMINI

Integrate Gemini into the ATHEER intelligence architecture.

Gemini must be one of the intelligence providers, not the entire trading system.

Use it for capabilities such as:

* Contextual market analysis.
* Economic-event interpretation.
* News interpretation.
* Complex analytical synthesis.
* Strategy research assistance.
* Explanation of quantitative findings.
* Conflict analysis between agents.
* Structured decision-support reasoning.

Implement an abstraction layer for AI providers.

This should permit future integration of additional models without redesigning the entire intelligence architecture.

Use structured outputs and schema validation.

The following operations must remain deterministic and independently verifiable:

* Price calculations.
* Technical-indicator calculations.
* Position sizing.
* Margin calculations.
* Risk calculations.
* Trading-rule evaluation.
* Order construction.
* Order submission.
* Execution reconciliation.

Never allow unvalidated free-form LLM text to become a direct broker order.

AI availability must not become an unnecessary single point of failure for the entire platform.

Implement appropriate fallback behavior using verified deterministic components.

Protect API keys and brokerage credentials through secure backend-side secret management.

Never expose sensitive credentials in frontend code, browser storage, source control, or application logs.

⸻

12. CONTINUOUS LEARNING AND STRATEGY EVALUATION

ATHEER must continuously improve its analytical capabilities through systematic evaluation.

Build an evidence-based improvement cycle:

Market Data → Analysis → Decision → Execution → Outcome → Performance Evaluation → Strategy Research → Validation → Controlled Improvement.

Implement:

* Trade outcome analysis.
* Strategy-specific performance tracking.
* Market-regime performance analysis.
* Walk-forward testing.
* Out-of-sample validation.
* Backtesting.
* Parameter sensitivity analysis.
* Execution quality measurement.
* Model-performance monitoring.
* Strategy degradation detection.

Do not assume that historical profitability guarantees future profitability.

Do not allow uncontrolled self-modification of production trading algorithms.

Keep the production strategy definitions, model versions, and risk settings traceable and reproducible.

⸻

13. CAPITAL.COM INTEGRATION

Preserve and improve the existing Capital.com integration.

Support the account capabilities available through the broker’s API.

The platform must support:

* Demo account connectivity.
* Live account connectivity.
* Account information.
* Market information.
* Historical data.
* Real-time data where available.
* Instrument information.
* Order submission.
* Order modification where supported.
* Order cancellation.
* Position monitoring.
* Stop Loss management.
* Take Profit management.
* Account balance and margin information.
* Execution feedback.
* Trade history.
* Reconciliation.

Use the actual broker API contracts and documented capabilities.

Do not simulate successful broker execution when an actual broker response has not been received.

Do not invent unsupported API functionality.

Keep all broker-dependent functionality isolated behind maintainable integration interfaces.

The first trading research priorities should include gold and oil CFDs, while keeping the architecture extensible to additional supported instruments.

⸻

14. PERFORMANCE AND ENGINEERING EFFICIENCY

Build the system for professional operational performance.

Prioritize:

* Low-latency market-data processing.
* Efficient event handling.
* Asynchronous I/O.
* Intelligent task scheduling.
* Controlled API consumption.
* Caching where appropriate.
* Efficient indicator computation.
* Prevention of duplicate orders.
* Idempotent execution operations.
* Reliable position reconciliation.
* Persistent decision records.
* Fault isolation.
* Automatic recovery.
* Resource monitoring.

Avoid unnecessary AI API requests.

Do not invoke Gemini for calculations that can be performed more accurately and efficiently through deterministic code.

Do not repeatedly analyze unchanged data without a meaningful reason.

Use event-driven processing wherever it improves responsiveness and efficiency.

The system must be designed to remain operational during temporary connectivity failures and recover safely when services become available again.

⸻

15. OBSERVABILITY AND INTELLIGENCE TRANSPARENCY

Build an intelligence monitoring capability that allows the owner to understand what ATHEER is doing.

Expose meaningful information such as:

* Current market regime.
* Active intelligence agents.
* Current analytical tasks.
* Evaluated strategies.
* Selected strategy.
* Trading opportunities.
* Decision rationale.
* Quantitative evidence.
* Confidence estimates.
* Current positions.
* Position-management actions.
* Execution status.
* Strategy performance.
* AI provider health.
* Broker connectivity.
* Operational health.

Provide clear explanations whenever an operation fails, a strategy becomes unavailable, an order is rejected, or the system encounters an abnormal condition.

Do not generate decorative AI activity indicators that do not reflect actual backend execution.

The interface must display real system state obtained from the actual backend.

⸻

16. SECURITY AND OPERATIONAL RELIABILITY

Maintain professional engineering standards.

Protect:

* Brokerage credentials.
* Gemini API credentials.
* Account information.
* Trading history.
* Application secrets.
* Internal communication channels.

Implement secure authentication and session management.

Use least-privilege access for technical services.

Keep audit records of actual decisions and execution events.

Protect against:

* Duplicate orders.
* Stale market data.
* Incorrect position state.
* API failures.
* Network interruptions.
* Partial executions.
* Race conditions.
* Invalid order parameters.
* Inconsistent broker and platform state.

The owner must retain direct control over platform configuration, connected accounts, and trading-mode settings.

Do not interpret these security and reliability requirements as permission to introduce additional per-trade authorization.

⸻

17. IMPLEMENTATION INSTRUCTIONS

Do not stop after generating a proposed architecture.

You are expected to perform real engineering work within the available project environment.

Follow this implementation sequence.

Phase 1 — Repository and Architecture Assessment

Inspect the existing project.

Identify the current:

* Application architecture.
* Frontend.
* Backend.
* Database.
* Broker integrations.
* AI integrations.
* Strategy infrastructure.
* Risk engine.
* Execution engine.
* Automation loops.
* Position management.
* Configuration system.
* Testing infrastructure.

Produce a clear implementation map.

Identify exactly which capabilities already exist and which are missing or defective.

Phase 2 — Architecture Integration

Introduce the ATHEER Intelligence architecture without destroying existing functionality.

Establish:

* Intelligence leadership.
* Agent contracts.
* Skills registry.
* Strategy registry.
* Orchestration interfaces.
* Quantitative interfaces.
* Decision contracts.
* Position-management interfaces.
* Performance-evaluation interfaces.

Avoid unnecessary duplication.

Phase 3 — Functional Intelligence Implementation

Implement actual intelligence capabilities.

Prioritize:

1. Market Intelligence.
2. Market Regime Detection.
3. Quantitative Research.
4. Strategy Intelligence.
5. Trade Decision.
6. Position Management.
7. Performance Analysis.
8. Agent Orchestration.

Ensure agents can exchange structured, validated information.

Phase 4 — Trading Integration

Connect the intelligence architecture to the actual trading infrastructure.

Ensure that valid manual and automated trading operations use the appropriate unified execution pathway.

Do not introduce additional platform-level authorization gates.

Preserve legitimate broker authentication and technical order validation.

Phase 5 — Continuous Operation

Implement efficient 24/7 operational capabilities.

Ensure that the system:

* Monitors market conditions.
* Maintains account and position awareness.
* Recovers from temporary service failures.
* Reconciles execution state.
* Avoids duplicate submissions.
* Continues evaluating trading opportunities when markets are available.

Phase 6 — Testing and Verification

Execute the available tests and introduce missing tests where necessary.

Test:

* Agent orchestration.
* Skills execution.
* Strategy selection.
* Market-regime detection.
* Quantitative calculations.
* Decision consistency.
* Manual trading.
* Automated trading.
* Broker integration.
* Order lifecycle.
* Position management.
* Risk calculations.
* Duplicate-order prevention.
* Recovery behavior.
* AI provider failures.
* Demo and live account configuration.

Use appropriate isolated environments for testing actual execution workflows.

Never report an unexecuted test as passed.

⸻

18. ENGINEERING GOVERNANCE

Apply these principles throughout implementation.

Preserve what works. Improve what is incomplete. Replace only what is demonstrably defective.

Additional rules:

* Do not rewrite functioning subsystems unnecessarily.
* Do not change unrelated features.
* Do not introduce requirements that were never requested.
* Do not create redundant architectural layers.
* Do not hide execution restrictions.
* Do not make unsupported claims about capabilities.
* Do not declare completion without evidence.
* Do not silently modify owner-defined configuration.
* Do not introduce an additional trade-authorization subsystem.
* Keep components modular and maintainable.
* Document important architectural decisions.
* Maintain compatibility with the existing platform.

When an implementation decision is unclear, inspect the actual code and infer the least disruptive solution consistent with the owner’s requirements.

Do not replace real implementation with mock functionality.

Do not confuse a successful build with a fully operational trading system.

⸻

19. DEFINITION OF SUCCESS

ATHEER Intelligence will be considered successfully implemented only when the actual platform demonstrates the following capabilities:

1. A functioning Chief Intelligence Agent.
2. Coordinated specialized AI agents.
3. A reusable Skills Library.
4. An extensible mathematical Trading Strategies Library.
5. Real-time or broker-supported market-data analysis.
6. Market-regime identification.
7. Adaptive strategy evaluation and selection.
8. Structured quantitative trade decisions.
9. Functional manual and automated execution.
10. Continuous open-position management.
11. Effective integration with Capital.com.
12. Demo and live account support.
13. Continuous operational monitoring.
14. Reliable execution reconciliation.
15. Evidence-based strategy evaluation.
16. Transparent intelligence and execution monitoring.
17. Resilient recovery from operational failures.
18. No unrequested additional platform-level trade authorization workflow.

The final system must be a functional trading platform, not merely an architectural demonstration.

⸻

20. FINAL ENGINEERING MANDATE

Build ATHEER as a professional autonomous trading intelligence system.

Think beyond individual indicators, isolated strategies, or a collection of AI prompts.

Engineer a unified intelligence architecture that can understand market conditions, combine quantitative evidence, select appropriate strategies, evaluate trading opportunities, execute valid decisions, continuously monitor positions, and learn from measured outcomes.

The system should operate continuously and decisively, with professional discipline and calibrated confidence.

Do not interpret confidence as a guarantee of market outcomes.

Do not assume that every market condition presents a profitable opportunity.

The system must recognize uncertainty, distinguish genuine opportunities from weak signals, and avoid decisions unsupported by sufficient evidence.

The objective is not to build an AI chatbot that talks about trading.

The objective is to build ATHEER — an intelligent, adaptive, continuously operating algorithmic trading system with real analytical capabilities and real trading execution.

Your immediate priority is to inspect the existing repository, understand its actual implementation, and begin the highest-value compatible engineering improvements.

Build once. Develop continuously. Preserve verified progress. Never restart without a demonstrated engineering necessity.
