package com.payroute.tests.reporting;

import com.aventstack.extentreports.ExtentTest;
import com.aventstack.extentreports.markuputils.CodeLanguage;
import com.aventstack.extentreports.markuputils.MarkupHelper;
import io.restassured.filter.Filter;
import io.restassured.filter.FilterContext;
import io.restassured.response.Response;
import io.restassured.specification.FilterableRequestSpecification;
import io.restassured.specification.FilterableResponseSpecification;

/** Logs every API call (method, URL, status, request + response body) into the current Extent test. */
public class ExtentRestFilter implements Filter {
    @Override
    public Response filter(FilterableRequestSpecification req, FilterableResponseSpecification resSpec, FilterContext ctx) {
        Response res = ctx.next(req, resSpec);
        ExtentTest test = ExtentManager.current();
        if (test != null) {
            String idem = req.getHeaders().getValue("Idempotency-Key");
            test.info(req.getMethod() + " " + req.getURI() + " → <b>" + res.getStatusCode() + "</b>"
                    + (idem != null ? " (Idempotency-Key: " + idem + ")" : ""));
            Object body = req.getBody();
            if (body != null) test.info(MarkupHelper.createCodeBlock(String.valueOf(body), CodeLanguage.JSON));
            String out = res.asString();
            if (out != null && !out.isBlank()) {
                test.info(MarkupHelper.createCodeBlock(out.length() > 4000 ? out.substring(0, 4000) + "…" : out, CodeLanguage.JSON));
            }
        }
        return res;
    }
}
