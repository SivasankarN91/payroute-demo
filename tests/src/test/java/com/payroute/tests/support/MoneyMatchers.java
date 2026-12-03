package com.payroute.tests.support;

import org.hamcrest.Description;
import org.hamcrest.Matcher;
import org.hamcrest.TypeSafeMatcher;

/**
 * JSON numbers come back as Integer (80) or Float (30.5) depending on their value, so
 * equalTo(80.0f) fails on 80. Compare money by value to the cent instead.
 */
public final class MoneyMatchers {
    private MoneyMatchers() {}

    public static Matcher<Number> money(double expected) {
        return new TypeSafeMatcher<>() {
            @Override
            protected boolean matchesSafely(Number actual) {
                return Math.round(actual.doubleValue() * 100) == Math.round(expected * 100);
            }

            @Override
            public void describeTo(Description d) {
                d.appendText("amount ").appendValue(expected);
            }
        };
    }
}
