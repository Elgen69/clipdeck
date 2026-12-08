# Grokbot Principal Engineer Talk — Full Transcript & Rule Digest

> **Source URL:** `https://www.facebook.com/reel/4697549327184409`
> **Speaker:** Lauren ("Potato"), Grokbot engineering team at xAI (talk covers ~17m03s, `1023.58s`)
> **Transcription Method:** Downloaded audio stream via `yt-dlp` and transcribed full audio locally with OpenAI Whisper (`base` model) on `2026-11-23`. Minor phonetic ASR spellings (e.g., `Gropbot`/`graph bot` for Grokbot, `SpaceX SI` for SpaceX / xAI, `lit rules`/`literals` for lint rules, `prose` transcribed as `pros`) are preserved transparently or clarified in brackets in the summary below.
> **Application:** Adopted in ClipDeck as [`docs/principal-engineer-rules.md`](../principal-engineer-rules.md), enforced by `scripts/standards/`.

---

## Key Rules Extracted 

1. **Inverted Pyramid of Trust (Invest in Environment, Not Just Prompts):**
   - Foundation (largest): Deterministic code guardrails — clean API design, architecture, strict types, compilers, linters (`lint rules`), dependency-graph analyzers, unit/integration tests.
   - Middle: Runtime & formal verification — Playwright / Chrome DevTools Protocol live checks, visual verification artifacts (screenshots, videos), property-based UI testing (`Bombadil`), user-facing statecharts (`statechart`), `Feature Map` shared vocabulary, reusable skill CLIs, and formal invariant checking (`TLA+`, `Lean`).
   - Top (smallest): Prose (`AGENTS.md`, skills, rules) — reserved strictly for things requiring human judgment.
2. **Codebase as Context ("Organic Architecture / Gardening"):**
   - Agents copy whatever exists in the codebase. Workarounds, hacks, deprecated code, and slop act like weeds and immediately get replicated across future agent PRs.
   - Whenever correcting an agent, encode the fix into a **deterministic lint/check rule first** and clean up existing occurrences rather than piling more lines into `AGENTS.md`.
3. **Ban Nuanced Footguns in Product Code ("Categorically Eliminate Slop"):**
   - High-nuance primitives (raw React `useEffect`, imperative timers like `setTimeout`, `requestAnimationFrame`, `requestIdleCallback`) cause stale state, jank, and GC thrash when written directly by agents. Ban direct usage in product UI code via lint rules with helpful error messages pointing to vetted abstractions/hooks.
4. **Context Through Directory Structure & Enforced Boundaries:**
   - Name top-level directories literally by runtime/layer responsibility (`core`, `features`, `shared`, `layout`, `app`) and ban forbidden cross-layer imports via deterministic analyzers/linters so agents cannot leak dependencies across boundaries.
5. **Ban 99% of Comments & Reject Comment/Markdown Rationalizations:**
   - Ban ~99% of code comments: they go stale, humans skip reading them, they are **not enforceable**, and agents abuse comments and inline markdown notes as an **escape hatch** to justify sloppy quick fixes instead of fixing root causes.
   - Watch out for agents over-rotating on minor feedback in Markdown docs and turning small tweaks into rigid superstition. Keep documentation/specs strictly outside `src/`.
6. **Review Verification Artifacts + Shared Feature Map:**
   - Maintain a `Feature Map` (site map of every user feature from the user's point of view) and reusable verification CLIs inside skills to cut token waste and ground agent edits.
   - Shift code review toward verifying concrete runtime artifacts (build/lint pass, OpenAPI checks, Playwright/CDP screenshots across mobile/desktop viewports, state transitions) rather than trusting plausible diffs.

---

## Full Timestamped Transcript (0:00 – 17:01)

```text
[0.0-2.0] All right.
[2.0-4.9] Again, my name is Potato.
[4.9-8.5] I work on Gropbot at SpaceX SI.
[8.5-11.2] Can I ask you to a quick show of hands?
[11.2-15.0] How many of you have ever looked at code that somebody else wrote?
[15.0-18.0] You thought, that's all slop.
[18.0-22.0] Well, I have two.
[22.0-27.6] But today I'm going to convince you that you can turn that slop into gold.
[30.4-34.0] And so I did something crazy last month, and I shipped 3,000
[34.0-36.0] employees crest to production.
[36.0-42.0] Now, before agents, we never really cared about volume, except for the outliers.
[42.0-45.8] And at my previous company, we call these people coding machines.
[45.8-51.0] People like Brett Taylor who famously wrote all of Google Maps in a weekend,
[51.0-54.0] just an insanely productive engineer.
[54.0-57.2] And well with agents, anyone can now be a coding machine.
[57.2-61.7] And my thesis is that the job of the software engineer, the meta of being a
[61.7-67.2] software engineer, is figuring out how to maintain or even improve the quality of your code,
[67.2-71.2] while massively increasing your productivity.
[71.2-74.2] To get there, some people like to call this a software factory.
[74.2-80.2] But I like to keep it simple, and I think of it as all about trust.
[80.2-84.2] Not blind trust, but investing in your agent's environment.
[84.2-88.2] So you can trust that your agents are going to do the right thing.
[88.2-92.2] Now, it takes quite a lot of effort to get there.
[92.2-97.2] And it took me six months to get to a point where I could ship thousands of pull requests
[97.2-99.2] a lot of them in my sleep.
[99.2-104.2] But it's certainly possible, and it will take you much less time than I did.
[104.2-111.2] So let's start by talking about how we move from a low trust environment to a high trust one.
[111.2-117.2] So this inverse pyramid is how I think about where to spend time on your agent's environment.
[117.2-122.2] The first two layers are deterministic, so using your code itself.
[122.2-128.2] So things like good API design, architecture, refactoring, or using literals, type systems,
[128.2-132.2] compilers, or different kinds of testing.
[132.2-140.2] And you can use both of these layers together to constrain what agents can do and force them to do the right thing by default.
[140.2-145.2] Verification, both runtime and formal are great tools to layer on to find bugs,
[145.2-150.2] and check properties and the invariance in your system that you want to hold true,
[150.2-156.2] and also help you check whether or not the agent understood your goals and your intent.
[156.2-159.2] And then finally, you want to layer with a little bit of pros.
[159.2-166.2] So things like rules, skills, agents.md, things that require judgment.
[167.2-169.2] But let's start with your code base.
[169.2-172.2] Agents generate their outputs based on their inputs.
[172.2-180.2] And so the quality of the input really matters, and it just so happens that your code base is one of the largest inputs.
[180.2-185.2] So whenever you're correcting your agent, think about how you can make that a deterministic check,
[185.2-192.2] instead of adding another line to your rules or your agents.md, because it's far more reproducible when it's in code,
[192.2-195.2] and it lets you trust it more.
[195.2-200.2] And the analogy that I like to use is that your code base is kind of like a garden.
[200.2-207.2] Code used to arrive a few pull requests at a time, and I remember going into work in 2024,
[207.2-211.2] and reviewing the three pull requests that my colleagues wrote.
[211.2-215.2] And today, that number is more like 300.
[215.2-220.2] So every engineer is now a team of hundreds or even thousands of agents,
[221.2-226.2] and code is arriving so rapidly that it almost feels like a continuous stream,
[226.2-230.2] and it almost feels organic like a living thing.
[230.2-235.2] And in this analogy, your code base, the constraints that you impose,
[235.2-241.2] the guard rules that you put up, are the concrete foundations that the new code that your agents write,
[241.2-245.2] grow around, just like the building in this picture.
[246.2-252.2] And so in many ways, the job of being a software engineer is kind of becoming like gardening.
[252.2-257.2] Because code is the biggest input for agents, it means that any work rounds,
[257.2-264.2] anti-patterns, deprecated code, tech depth, that's now likely to be just copied by the next agent,
[264.2-268.2] since it looks like the established pattern in your code base.
[268.2-273.2] And it's like you have some weeds or pests growing in your garden,
[273.2-278.2] and they spread everywhere before you know it.
[278.2-285.2] So you want to make your code base as pristine as possible so that agents are always copying the good stuff.
[285.2-288.2] Alright, let's look at some real examples.
[288.2-295.2] So Dune is a client framework that we created for Gropbot to implement this idea for organic architecture.
[295.2-298.2] It's not really that interesting technically.
[298.2-303.2] You can kind of think of Dune as kind of like next JS for Electron Apps.
[303.2-309.2] But the interesting part of Dune is that it has a lot of constraints and lit rules that we've encoded,
[309.2-314.2] a lot of the lessons that we've learned building this up applications.
[314.2-321.2] And one such lesson is that anything that requires nuance to use well often leads to slough.
[321.2-325.2] Your classic example is use effect and react.
[325.2-329.2] It has its use cases, but it's often misused.
[329.2-333.2] Some people joke that you need a PhD to use use effect.
[333.2-337.2] In other words, it really requires a lot of nuance to use well.
[337.2-341.2] And agents are not good at using it.
[341.2-345.2] So our solution has been to just ban it in product code.
[345.2-350.2] And it's really only allowed in some places inside of Dune APIs.
[350.2-354.2] Effectively, this problem has now been categorically eliminated.
[354.2-358.2] And we never need to catch that during code review again.
[358.2-363.2] Another interesting pattern that we use is context through direct restructure.
[363.2-367.2] So one anti-pattern that we saw with cursor, which is an electron app,
[367.2-372.2] is that agents would often import main thread code into the render thread,
[372.2-375.2] which would cause long tasks and jank.
[375.2-380.2] So in Grapa and in Dune apps, we've made this very, very conventional.
[380.2-385.2] We have these two top level directories, literally called electron renderer and electron main.
[385.2-393.2] And imports between them are forbidden or banned by our dependency graph analyzer and some literals.
[393.2-399.2] And again, these are simple literals to set up, but it means one less thing that we need to review
[399.2-404.2] and think about during code review.
[404.2-409.2] And then one more surprising thing that I've seen is agents using markdown.
[409.2-414.2] So things like documentation, code comments, rules or skills.
[414.2-419.2] And they use this as a place to write down their justifications for not doing the right thing.
[419.2-424.2] Or I don't know if you've ever seen this, but they'll over rotate on some small correction that you made.
[424.2-430.2] And they treat it like a hard rule that can never be broken ever again.
[430.2-432.2] And here's another example from cursor.
[432.2-435.2] So agents really loved using imperative timers.
[435.2-439.2] So things like set timeout, request animation frame, request idle callback.
[439.2-447.2] And they were using these as quick fixes because they were really patching over an architecture clash between
[447.2-451.2] VS codes imperative style and reacts to clarity of style.
[451.2-458.2] So our choice of architecture actually made both the client and the agent performance much worse.
[459.2-463.2] And if you've ever done any performance work in JavaScript, you'll know that when you have tons of timers
[463.2-471.2] being rapidly created and destroyed, causes a lot of major garbage collection, which causes a lot of lag and jing.
[471.2-476.2] But the worst part is that agents wrote a lot of code comments, like you can see in red here,
[476.2-479.2] explaining why this quick fix was justified.
[479.2-487.2] And before you know it, we had timers spreading everywhere and the performance of the app really suffered.
[488.2-497.2] Now in Gropbot, we learned our lesson there and we decided to just ban 99% of comments because they go still easily.
[497.2-500.2] Humans just really don't bother reading the comments, so I'll be right.
[500.2-509.2] And again, it gives an agent the an escape hatch to justify not doing the right thing because it's hard.
[509.2-512.2] And the worst part about comments though is that they're not enforceable.
[513.2-522.2] So what seems well intentioned, you know, like I'm going to tell the next agent not to do something, never ends up actually being anything that you can trust.
[522.2-530.2] So in Gropbot and in Dune, we now have lit rules that give good and very helpful error messages,
[530.2-537.2] telling the agent to fix the root cause, the real problem, rather than just patch around it.
[538.2-543.2] And so our general principle is that every time we correct our agents, it turns it to one of these deterministic checks.
[543.2-551.2] Or we think about how to categorically eliminate that problem in the code through better API design, through better architecture.
[551.2-558.2] And if you do this enough times, you'll find that you have just less things to look up for in code review.
[558.2-562.2] And at some point you realize there's nothing left to review.
[562.2-568.2] And you can just let agents merge their most of their own pull requests.
[568.2-578.2] All right, moving on verification is also a really big part of how we make our agent more autonomous and also increase our confidence and trust in their work.
[578.2-583.2] And our code review process has now really shrunk into looking at verification artifacts instead.
[583.2-589.2] So things like videos, screenshots, diagrams, formal verification.
[590.2-595.2] And the most basic example of this is runtime verification, which is just a fancy way of saying,
[595.2-604.2] giving your agent away to run the code for itself and use debugging tools that human developers use as well, like the Chrome Dev Tools Protocol.
[604.2-609.2] In our runtime verification skills, we have this thing that we call a feature map.
[609.2-616.2] And that's basically kind of like a site map of all of the features that are available in your application from the user's point of view.
[616.2-624.2] And so with this, agents don't need to guess when you say, you know, the thingy in the left sidebar, it gives you some shared vocabulary.
[624.2-636.2] And we also make use of custom CLIs inside these skills so that agents can reuse the CLI and the driver every time, which cuts down on token usage and is also testable.
[637.2-641.2] And then recently, we've also started looking at formal verification.
[641.2-649.2] So we now use TLA Plus to do some model checking of major user flows, such as notifications across multiple devices and platforms.
[649.2-653.2] We use a lean as well for proving certain algorithms.
[653.2-662.2] For example, we have our own, we wrote our own custom virtualization library and we use a lean there to check that we don't have flickering or jittering problems.
[663.2-666.2] And we're still experimenting with this approach overall.
[666.2-672.2] It seems very promising. We've already found quite a few bugs with formal verification.
[672.2-682.2] But it's certainly not a silver bullet and we're treating it as another tool, another layer in our agents environment.
[682.2-685.2] And then this is a very fast video.
[686.2-691.2] Another thing that we just started looking at is property based testing as well for UIs.
[691.2-693.2] So we use this library called Bombadil.
[693.2-699.2] And this is also caught a few UI bugs for us already.
[699.2-702.2] So zooming out, I saw this tweet from Cindy.
[702.2-712.2] And six months ago, she said that she was talking about not being able to trust her agents because of several bugs that were getting merged.
[713.2-718.2] And really what was missing for her in being able to trust her agents was the verification process.
[718.2-723.2] And now six months later, she says that 70% of her daily tokens go into verification.
[723.2-730.2] And I'd say that that tracks with what I see as well that most of my token usage goes to verification.
[730.2-738.2] And if you really look closely at her process, none of these things here are new or novel techniques that we've never had before.
[738.2-748.2] These are just good software engineering tools, but ones that might have been prohibitively expensive to use before as they were hard to understand or maintain.
[748.2-751.2] But agents drastically cut this cost down.
[751.2-762.2] And really we're entering a golden age of software testing and verification because agents let us test everything to a much greater degree than used to be economical.
[763.2-770.2] And then formal verification can also help you better be instant about how your product should work and whether your agents really understand your intent and goals.
[770.2-780.2] I made this new skill called state chart in my plug-in PSAC, potato stack, which helps you visualize state machines from the user's point of view.
[780.2-786.2] And I find this much easier to review alongside the videos and screenshots that we provide.
[786.2-788.2] And so that's been great.
[788.2-790.2] Sorry for the flashbang.
[791.2-794.2] Okay, now let's look at what the promised land looks like.
[794.2-799.2] What do you get in return for all of this investment?
[799.2-805.2] So on the growth bot team, our velocity is taking off and rapidly increasing.
[805.2-813.2] And last month our team shipped a ridiculous 11,000 pull requests through production, which is a wild number.
[813.2-821.2] And our pace of releasing the client is also increased and we cut a new stable version about once a day.
[821.2-832.2] And then the core team is also shipping much more and we also have a lot more casual or drive by contributors who don't always have a lot of context.
[832.2-834.2] But they're also contributing.
[834.2-842.2] And in October we had about 227 people who contributed at least one pull request.
[842.2-847.2] So despite this velocity accelerating, you might be thinking to yourself, like, is this going to be chaos?
[847.2-848.2] Is this going to be a bunch of slop?
[848.2-857.2] And actually the number of PRs that get reverted has actually gotten lower on a relative basis and a steady at about half a percent.
[857.2-871.2] But I think the really interesting thing about this shipping pace and this volume of pull requests is that the performance of graph bot has stayed not just stable, but has improved on multiple dimensions compared to when we launched.
[871.2-878.2] So start up, typing, opening new chats, switching chats, all of this has gotten faster.
[878.2-883.2] And keep in mind, graph bot is still an electron app for now.
[883.2-889.2] So there is a ceiling, right? But it's already much faster than any other agent you guys out there.
[889.2-897.2] And for an electron app with this high velocity and this many people contributing, I'd say that's pretty good.
[898.2-908.2] So before you jump into building out a software factory and automating everything that you can, whenever you correct your agent, try and do it by improving your code base first.
[908.2-915.2] Start with a lint rule to prevent new occurrences of anti-patterns and then clean up those old patterns as well.
[915.2-919.2] And then make sure that your verification story is really strong.
[920.2-924.2] A lot of this work is a prerequisite to automation anyway.
[924.2-930.2] And if your inner coding loop produces slop, then automating that loop just produces more slop.
[930.2-936.2] And you need to throw more and more and more tokens at the problem, which we all know is very expensive.
[936.2-948.2] And once you meet these investments into your code base, static analysis, runtime and formal verification, you'll start to find that many things become possible with these foundations.
[949.2-954.2] And that you can really easily build your own factory on top of these foundations.
[954.2-958.2] And when you're ready, Gropbot is a great way to build that obelute.
[958.2-968.2] We have tons of connectors, routines that can kick off cursor cloud agents and projects, which let you orchestrate thousands of hundreds or even thousands of agents.
[968.2-977.2] And as a quick example, whenever we cut a new release now, Gropbot will automatically spin up a new cursor project for us that will fuzz the entire application,
[978.2-983.2] the entire build, and it will find bugs by running the app and using it like a real user.
[983.2-991.2] And then it's going to open fixed PRs for each of those bugs that it finds and it's going to auto merge it as a craziest at sounds.
[991.2-996.2] And that's because our code base is good enough that pull requests tend to just be good by default.
[996.2-1001.2] And most product code that we land no longer really requires deep human review.
[1002.2-1016.2] So, when you have solid foundations and good organic architecture, you can turn slop into gold and you can ship with high quality high velocity without compromising on quality.
[1016.2-1021.2] My name is Patel, also known as Lauren. Thanks for you again for listening to my talk.
```
